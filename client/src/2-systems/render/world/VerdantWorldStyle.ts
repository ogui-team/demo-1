// File: client/src/2-systems/render/world/VerdantWorldStyle.ts
//
// ONE SWITCH FOR THE VERDANT LOOK
// -------------------------------
// The tech demo's look is not a set of materials: it is the renderer's tone
// mapping, the live pipeline's resolution/quantisation settings, and the
// composite look. The hub needs the same three, applied to the live
// engine rather than to a private scene, so this module owns the save/restore.
//
// WHY IT IS NOT A SECOND PIPELINE
// -------------------------------
// The engine already has a live pipeline and a composite-look registry. A second
// pipeline would be a second frame architecture — the exact failure
// `CompositeLooks` was written to end. This module only changes the live one and
// puts it back.
//
// BIOME SCOPING
// -------------
// The first version applies to the whole hub: the hub is one continuous world,
// and the forest/frontier biomes are the majority of what the player sees. A
// biome-keyed variant can read the same snapshot and reapply on biome change
// without touching the world builder.

import * as THREE from 'three';
import {
  applyActivePipelineLook,
  applyActivePipelineOverrides,
  getActivePipelineConfig,
  getActiveRenderLook,
  type PS1PipelineConfig,
} from '../PS1RenderingPipeline';
import type { RenderLook } from './CompositeLooks';
import { setRenderBudgetOverride } from '@engine/1-kernel/core/PerformanceBudgets';

interface SavedStyle {
  readonly toneMapping: THREE.ToneMapping;
  readonly exposure: number;
  readonly pipeline: PS1PipelineConfig | null;
  readonly look: RenderLook | null;
}

let saved: SavedStyle | null = null;

/**
 * The look the demo shipped: no PS1 quantiser, ps2 grade.
 *
 * `internalResolutionScale` is 0.5, NOT 1. The hub used to pin full native
 * resolution, which bypassed the adaptive-resolution loop and the forced `low`
 * tier band (0.25–0.5) the rest of the engine is tuned around — the hub rendered
 * 4–6× the pixels of any other mode and was the single biggest fill-rate cost
 * (measured on a GTX 1060: 4,196 draw calls, 48 ms render, 15 fps). 0.5 keeps the
 * ps2 look (no pixelation, ACES grade) at a quarter of the pixels; the adaptive
 * loop owns the scale from there and can drop to 0.25 if frames are still long.
 * The quantisation/tone mapping are what read as "ps2", not native resolution.
 *
 * `renderScale` 0.5 caps the BACKBUFFER too (the composite is the only full-res
 * pass), so the whole frame is a quarter of the pixels and the browser upscales
 * the canvas. The DOM HUD stays sharp. This is the lever that reaches 60 fps on a
 * fill-bound host; `internalResolutionScale` alone only shrank the world target.
 */
export const VERDANT_STYLE_PIPELINE: PS1PipelineConfig = {
  enableResolutionScaling: true,
  internalResolutionScale: 0.5,
  renderScale: 0.5,
  enableColorQuantization: false,
  colorBits: 8,
  enableDithering: false,
  ditheringIntensity: 0,
  enableDepthFog: false,
  enableFilmGrain: false,
  enableVignette: true,
  vignetteIntensity: 0.3,
};

/**
 * Apply the verdant look to the live renderer and pipeline.
 *
 * Idempotent: a second call while active is a no-op, so two launch paths cannot
 * each capture a snapshot of the other's changes. Returns false when there is no
 * renderer (the runtime is not booted far enough).
 */
export function applyVerdantWorldStyle(renderer: THREE.WebGLRenderer | null): boolean {
  if (renderer === null) return false;
  if (saved !== null) return true;

  const pipeline = getActivePipelineConfig();
  saved = {
    toneMapping: renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    pipeline: pipeline === null ? null : { ...pipeline },
    look: getActiveRenderLook(),
  };

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  applyActivePipelineOverrides(VERDANT_STYLE_PIPELINE);
  applyActivePipelineLook('ps2');
  return true;
}

/** Put the renderer and pipeline back exactly as they were. Idempotent. */
export function restoreVerdantWorldStyle(renderer: THREE.WebGLRenderer | null): void {
  if (saved === null) return;
  if (renderer !== null) {
    renderer.toneMapping = saved.toneMapping;
    renderer.toneMappingExposure = saved.exposure;
  }
  if (saved.pipeline !== null) {
    applyActivePipelineOverrides(saved.pipeline);
  }
  if (saved.look !== null) {
    applyActivePipelineLook(saved.look);
  }
  saved = null;
}

export function isVerdantWorldStyleActive(): boolean {
  return saved !== null;
}

/**
 * PERFORMANCE ONLY — the resolution/budget half of the verdant style, with NONE
 * of the look (no ps2 grade, no ACES, no vignette).
 *
 * The forest-demo overlay used to bundle this with the look. Removing the demo
 * dropped the hub back to full native resolution AND the default ~180k-triangle
 * render budget, which the forest terrain (~823k tris) exceeds every frame — the
 * budget check throws in dev, so the frame fails and the hub crawls. This puts
 * back only the two performance levers:
 *   - `renderScale` 0.5: the whole frame is a quarter of the pixels (the single
 *     biggest fill-rate lever on a fill-bound host; the adaptive loop owns the
 *     scale from there and can drop to 0.25).
 *   - a raised render budget so the terrain fits without throwing.
 * The composite look and tone mapping are left exactly as they were.
 */
const PERFORMANCE_PIPELINE: PS1PipelineConfig = {
  enableResolutionScaling: true,
  internalResolutionScale: 0.5,
  renderScale: 0.5,
  enableColorQuantization: false,
  colorBits: 8,
  enableDithering: false,
  ditheringIntensity: 0,
  enableDepthFog: false,
  enableFilmGrain: false,
  enableVignette: false,
  vignetteIntensity: 0,
};

const PERFORMANCE_BUDGET = {
  maxDrawCalls: 12_000,
  maxTriangles: 14_000_000,
  maxShadowCasters: 400,
  maxMaterials: 12_000,
};

let performanceActive = false;
let performanceSavedPipeline: PS1PipelineConfig | null = null;

/**
 * Toggle the performance-only mode. Idempotent: a second `true` is a no-op, so
 * the three launch paths cannot each snapshot the other's changes. `false`
 * restores the pipeline and budget exactly as they were.
 */
export function setVerdantPerformanceMode(enabled: boolean): void {
  if (enabled === performanceActive) return;
  if (enabled) {
    const current = getActivePipelineConfig();
    performanceSavedPipeline = current === null ? null : { ...current };
    setRenderBudgetOverride(PERFORMANCE_BUDGET);
    applyActivePipelineOverrides(PERFORMANCE_PIPELINE);
    performanceActive = true;
    return;
  }
  setRenderBudgetOverride(null);
  if (performanceSavedPipeline !== null) {
    applyActivePipelineOverrides(performanceSavedPipeline);
  }
  performanceSavedPipeline = null;
  performanceActive = false;
}

export function isVerdantPerformanceModeActive(): boolean {
  return performanceActive;
}