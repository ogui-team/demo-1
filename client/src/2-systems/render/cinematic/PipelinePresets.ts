// File: client/src/2-systems/render/cinematic/PipelinePresets.ts
//
// BENCHMARKING THE POST-PROCESSING PIPELINE
// -----------------------------------------
// The geometry ladder in `FlythroughSweep` answers "how much can the GPU draw".
// This answers a different question that the same ladder cannot: "what is the
// frame pipeline costing us", and specifically whether any single post effect is
// expensive enough to be worth its frame budget.
//
// WHY THIS IS A SEPARATE LADDER
// -----------------------------
// Because you cannot attribute a cost you varied two things at once. A rung that
// changed both the triangle count and the post-processing configuration would
// produce one number that could mean anything. Here the scene is FIXED and only
// the pipeline moves, which is what makes the deltas attributable.
//
// WHY THE ORDER IS: OFF FIRST, THEN ON ONE AT A TIME, THEN EVERYTHING
// ---------------------------------------------------------------------
// "Everything off" is the reference — the floor, the cost of drawing the world
// and nothing else. Each single-feature rung above it is that feature's MARGINAL
// cost, which is a difference rather than an absolute, and the summary reports
// differences for exactly that reason. An absolute number here would mostly be
// measuring the scene, which is held constant on purpose.
//
// RESOLUTION SCALING IS A SPECIAL CASE
// ------------------------------------
// `internalResolutionScale` changes the size of the offscreen buffer the WORLD is
// drawn into, not just a uniform in the composite shader. Turning it off is
// therefore the largest single lever in this ladder: it multiplies the world
// pass's fill cost by 1/scale². It gets its own rungs for that reason and is the
// one number here most likely to be worth acting on.
//
// NO DUPLICATED DEFAULTS
// ----------------------
// The "shipped" rung does not restate the engine's configuration — it snapshots
// the live one. A literal copy would drift the first time someone tuned the
// pipeline in the bootstrap, and the benchmark would go on reporting that the
// game costs something the game no longer costs.

import type { PS1PipelineConfig } from '../PS1RenderingPipeline';
import type { SweepRung } from './FlythroughSweep';

/** A named pipeline configuration. Partial: anything omitted is left alone. */
export type PipelinePreset = PS1PipelineConfig;

/**
 * The ladder.
 *
 * `config: {}` on the shipped rung is not a no-op setting — it is resolved
 * against the LIVE pipeline before the sweep starts, because a literal copy of
 * the engine's defaults would go stale the first time someone tuned the
 * bootstrap and the benchmark would go on reporting that the game costs
 * something the game no longer costs.
 */
export const PIPELINE_RUNGS: ReadonlyArray<SweepRung<PipelinePreset>> = [
  { label: 'everything off (floor)', config: {
    enableResolutionScaling: false,
    enableColorQuantization: false,
    enableDithering: false,
    enableVertexJitter: false,
    enableDepthFog: false,
    enableFilmGrain: false,
    enableVignette: false,
  } },
  { label: '+ colour quantisation', config: { enableColorQuantization: true, colorBits: 5 } },
  { label: '+ dithering', config: { enableDithering: true, ditheringIntensity: 0.25 } },
  { label: '+ depth fog', config: { enableDepthFog: true, fogIntensity: 0.3 } },
  { label: '+ film grain', config: { enableFilmGrain: true, filmGrainIntensity: 0.08 } },
  { label: '+ vignette', config: { enableVignette: true, vignetteIntensity: 0.25 } },
  // Jitter is deliberately AFTER the GPU features: it perturbs vertex positions
  // on the CPU, so its cost lands in `cpu update` rather than in GPU time, and
  // putting it last keeps the GPU-side deltas contiguous and comparable.
  { label: '+ vertex jitter (cpu)', config: { enableVertexJitter: true, jitterAmount: 0.001 } },
  { label: 'SHIPPED (live config)', config: {}, shipped: true },
  { label: 'SHIPPED at full resolution', config: { internalResolutionScale: 1.0 }, shipped: true },
  { label: 'SHIPPED at half resolution', config: { internalResolutionScale: 0.35 }, shipped: true },
];