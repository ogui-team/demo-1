// File: client/src/2-systems/render/world/VerdantWorldStyle.ts
//
// ONE SWITCH FOR THE VERDANT LOOK
// -------------------------------
// The tech demo's look is not a set of materials: it is the renderer's tone
// mapping, the live pipeline's resolution/quantisation settings, and the
// composite look. The Aurelia hub needs the same three, applied to the live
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

interface SavedStyle {
  readonly toneMapping: THREE.ToneMapping;
  readonly exposure: number;
  readonly pipeline: PS1PipelineConfig | null;
  readonly look: RenderLook | null;
}

let saved: SavedStyle | null = null;

/** The look the demo shipped: full resolution, no PS1 quantiser, ps2 grade. */
export const VERDANT_STYLE_PIPELINE: PS1PipelineConfig = {
  enableResolutionScaling: true,
  internalResolutionScale: 1,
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