/**
 * AdminPanelGraphics — the GRAPHICS tab of the unified admin & debug panel.
 *
 * WHAT THIS SUITE IS FOR
 * ----------------------
 * The GRAPHICS tab exposes every render effect the engine owns: composite
 * look, post-processing, bloom/tone mapping, depth of field, SSAO,
 * volumetric fog, cascaded shadows, screen-space weather, adaptive quality
 * and resolution scale.
 *
 * THE CASES
 * ---------
 *  1. every toggle writes through its dep and flips the mirrored state;
 *  2. every slider clamps into its documented range and writes through its dep;
 *  3. refreshGraphicsState() reads back live values from the owning systems;
 *  4. a dep that returns null leaves the mirrored state untouched (the panel
 *     never drifts from what the renderer is actually doing);
 *  5. the composite look buttons cycle through all five looks;
 *  6. SSAO, DoF, bloom, volumetric fog, cascaded shadows and weather each
 *     have their own toggle + parameter set.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  AdminPanelController,
  type AdminPanelDependencies,
  type AdminTabId,
  type GraphicsState,
} from '@engine/2-systems/editor/admin/AdminPanelController';
import type { RenderLook } from '@engine/2-systems/render/world/CompositeLooks';

/** Minimal controller deps: every graphics dep is a spy we can assert on. */
function makeControllerDeps(
  overrides: Partial<AdminPanelDependencies> = {},
): AdminPanelDependencies {
  const deps: AdminPanelDependencies = {
    registry: { getSystem: <T = unknown>(_id: string): T | null => null },
    now: () => 0,
    getLocalPlayerId: () => null,
    getLocalPlayerPosition: () => null,
    getCamera: () => null,
    getScene: () => null,
    getConsole: () => null,
    getPlayController: () => null,
    setTimeScale: () => {},
    requestFrameStep: () => {},
    setFogDensity: () => {},
    getFogDensity: () => 0.08,
    setSunAngles: () => {},
    setSunIntensity: () => {},
    setAmbientIntensity: () => {},
    teleport: () => {},
    notify: () => {},
    ...overrides,
  };
  return deps;
}

function graphicsDeps(overrides: Partial<AdminPanelDependencies> = {}): {
  deps: AdminPanelDependencies;
  calls: string[];
} {
  const calls: string[] = [];
  const record = (name: string, ..._args: unknown[]) => {
    calls.push(`${name}(${_args.join(', ')})`);
  };

  const deps: AdminPanelDependencies = {
    registry: { getSystem: <T = unknown>(_id: string): T | null => null },
    now: () => 0,
    getLocalPlayerId: () => null,
    getLocalPlayerPosition: () => null,
    getCamera: () => null,
    getScene: () => null,
    getConsole: () => null,
    getPlayController: () => null,
    setTimeScale: () => {},
    requestFrameStep: () => {},
    setFogDensity: () => {},
    getFogDensity: () => 0.08,
    setSunAngles: () => {},
    setSunIntensity: () => {},
    setAmbientIntensity: () => {},
    teleport: () => {},
    notify: () => {},
    // ── Graphics deps ──
    setGraphicsLook: (look) => record('setGraphicsLook', String(look)),
    getGraphicsLook: () => null,
    setPostProcessingEnabled: (enabled) => record('setPostProcessingEnabled', String(enabled)),
    getPostProcessingEnabled: () => null,
    setFogEnabled: (enabled) => record('setFogEnabled', String(enabled)),
    getFogEnabled: () => null,
    setLightingEnabled: (enabled) => record('setLightingEnabled', String(enabled)),
    getLightingEnabled: () => null,
    setCameraEffectsEnabled: (enabled) => record('setCameraEffectsEnabled', String(enabled)),
    getCameraEffectsEnabled: () => null,
    setPipelineEnabled: (enabled) => record('setPipelineEnabled', String(enabled)),
    getPipelineEnabled: () => null,
    setFilmGrainIntensity: (intensity) => record('setFilmGrainIntensity', String(intensity)),
    getFilmGrainIntensity: () => null,
    setVignetteIntensity: (intensity) => record('setVignetteIntensity', String(intensity)),
    getVignetteIntensity: () => null,
    setPipelineFogIntensity: (intensity) => record('setPipelineFogIntensity', String(intensity)),
    getPipelineFogIntensity: () => null,
    setPipelineDithering: (intensity) => record('setPipelineDithering', String(intensity)),
    getPipelineDithering: () => null,
    setPipelineColorBits: (bits) => record('setPipelineColorBits', String(bits)),
    getPipelineColorBits: () => null,
    setCrunchySettings: (settings) => record('setCrunchySettings', JSON.stringify(settings)),
    getCrunchySettings: () => null,
    setAdaptiveQualityEnabled: (enabled) => record('setAdaptiveQualityEnabled', String(enabled)),
    getAdaptiveQualityEnabled: () => null,
    setManualResolutionScale: (scale) => record('setManualResolutionScale', String(scale)),
    getManualResolutionScale: () => null,
    setSSAOEnabled: (enabled) => record('setSSAOEnabled', String(enabled)),
    getSSAOEnabled: () => null,
    setSSAORadius: (radius) => record('setSSAORadius', String(radius)),
    getSSAORadius: () => null,
    setSSAOStrength: (strength) => record('setSSAOStrength', String(strength)),
    getSSAOStrength: () => null,
    setSSAOBias: (bias) => record('setSSAOBias', String(bias)),
    getSSAOBias: () => null,
    setSSAOSamples: (samples) => record('setSSAOSamples', String(samples)),
    getSSAOSamples: () => null,
    setSSAOBlurPasses: (passes) => record('setSSAOBlurPasses', String(passes)),
    getSSAOBlurPasses: () => null,
    setDepthOfFieldEnabled: (enabled) => record('setDepthOfFieldEnabled', String(enabled)),
    getDepthOfFieldEnabled: () => null,
    setDOFFocusDistance: (distance) => record('setDOFFocusDistance', String(distance)),
    getDOFFocusDistance: () => null,
    setDOFAperture: (aperture) => record('setDOFAperture', String(aperture)),
    getDOFAperture: () => null,
    setDOFFocalLength: (focalLength) => record('setDOFFocalLength', String(focalLength)),
    getDOFFocalLength: () => null,
    setDOFMaxBlurRadius: (radius) => record('setDOFMaxBlurRadius', String(radius)),
    getDOFMaxBlurRadius: () => null,
    setDOFBlurPasses: (passes) => record('setDOFBlurPasses', String(passes)),
    getDOFBlurPasses: () => null,
    setPostProcessEnabled: (enabled) => record('setPostProcessEnabled', String(enabled)),
    getPostProcessEnabled: () => null,
    setBloomEnabled: (enabled) => record('setBloomEnabled', String(enabled)),
    getBloomEnabled: () => null,
    setBloomThreshold: (threshold) => record('setBloomThreshold', String(threshold)),
    getBloomThreshold: () => null,
    setBloomIntensity: (intensity) => record('setBloomIntensity', String(intensity)),
    getBloomIntensity: () => null,
    setExposure: (exposure) => record('setExposure', String(exposure)),
    getExposure: () => null,
    setSaturation: (saturation) => record('setSaturation', String(saturation)),
    getSaturation: () => null,
    setContrast: (contrast) => record('setContrast', String(contrast)),
    getContrast: () => null,
    setPostProcessVignette: (vignette) => record('setPostProcessVignette', String(vignette)),
    getPostProcessVignette: () => null,
    setVolumetricFogEnabled: (enabled) => record('setVolumetricFogEnabled', String(enabled)),
    getVolumetricFogEnabled: () => null,
    setVolumetricFogDensity: (density) => record('setVolumetricFogDensity', String(density)),
    getVolumetricFogDensity: () => null,
    setVolumetricFogHeightScale: (scale) => record('setVolumetricFogHeightScale', String(scale)),
    getVolumetricFogHeightScale: () => null,
    setVolumetricFogDistanceScale: (scale) => record('setVolumetricFogDistanceScale', String(scale)),
    getVolumetricFogDistanceScale: () => null,
    setVolumetricFogColor: (color) => record('setVolumetricFogColor', String(color)),
    getVolumetricFogColor: () => null,
    setCascadedShadowsEnabled: (enabled) => record('setCascadedShadowsEnabled', String(enabled)),
    getCascadedShadowsEnabled: () => null,
    setScreenSpaceWeatherEnabled: (enabled) => record('setScreenSpaceWeatherEnabled', String(enabled)),
    getScreenSpaceWeatherEnabled: () => null,
    setWeatherType: (type) => record('setWeatherType', String(type)),
    getWeatherType: () => null,
    setWeatherIntensity: (intensity) => record('setWeatherIntensity', String(intensity)),
    getWeatherIntensity: () => null,
    ...overrides,
  };
  return { deps, calls };
}

describe('AdminPanelController — GRAPHICS tab', () => {
  let controller: AdminPanelController;
  let calls: string[];

  beforeEach(() => {
    const { deps, calls: depCalls } = graphicsDeps();
    calls = depCalls;
    controller = new AdminPanelController(deps);
  });

  afterEach(() => {
    controller.dispose?.();
  });

  // ── Composite look ─────────────────────────────────────────────────────

  const LOOKS: RenderLook[] = ['raw', 'ps1', 'crunchy', 'modern', 'ps2'];

  for (const look of LOOKS) {
    it(`sets composite look to ${look}`, () => {
      controller.setGraphicsLook(look);
      expect(controller.graphics.look).toBe(look);
      expect(calls).toContain(`setGraphicsLook(${look})`);
    });
  }

  // ── Master switches ────────────────────────────────────────────────────

  it('toggles post-processing', () => {
    expect(controller.graphics.postProcessing).toBe(false);
    controller.togglePostProcessing();
    expect(controller.graphics.postProcessing).toBe(true);
    expect(calls).toContain('setPostProcessingEnabled(true)');
    controller.togglePostProcessing(false);
    expect(controller.graphics.postProcessing).toBe(false);
    expect(calls).toContain('setPostProcessingEnabled(false)');
  });

  it('toggles fog', () => {
    controller.toggleFog();
    expect(controller.graphics.fog).toBe(false);
    expect(calls).toContain('setFogEnabled(false)');
  });

  it('toggles lighting', () => {
    controller.toggleLighting();
    expect(controller.graphics.lighting).toBe(false);
    expect(calls).toContain('setLightingEnabled(false)');
  });

  it('toggles camera effects', () => {
    controller.toggleCameraEffects();
    expect(controller.graphics.cameraEffects).toBe(false);
    expect(calls).toContain('setCameraEffectsEnabled(false)');
  });

  it('toggles render pipeline', () => {
    controller.togglePipeline();
    expect(controller.graphics.pipeline).toBe(false);
    expect(calls).toContain('setPipelineEnabled(false)');
  });

  it('toggles SSAO', () => {
    expect(controller.graphics.ssao).toBe(false);
    controller.toggleSSAO();
    expect(controller.graphics.ssao).toBe(true);
    expect(calls.some((c) => c.startsWith('setSSAOEnabled(true)'))).toBe(true);
    controller.toggleSSAO(false);
    expect(controller.graphics.ssao).toBe(false);
    expect(calls.some((c) => c.startsWith('setSSAOEnabled(false)'))).toBe(true);
  });

  // ── PS1 pipeline effects ───────────────────────────────────────────────

  it('sets film grain intensity and clamps', () => {
    controller.setFilmGrainIntensity(0.5);
    expect(controller.graphics.filmGrain).toBe(0.5);
    expect(calls).toContain('setFilmGrainIntensity(0.5)');

    controller.setFilmGrainIntensity(-1);
    expect(controller.graphics.filmGrain).toBe(0);

    controller.setFilmGrainIntensity(2);
    expect(controller.graphics.filmGrain).toBe(1);
  });

  it('sets vignette intensity', () => {
    controller.setVignetteIntensity(0.75);
    expect(controller.graphics.vignette).toBe(0.75);
    expect(calls).toContain('setVignetteIntensity(0.75)');
  });

  it('sets pipeline fog intensity', () => {
    controller.setPipelineFogIntensity(0.3);
    expect(controller.graphics.pipelineFog).toBe(0.3);
    expect(calls).toContain('setPipelineFogIntensity(0.3)');
  });

  it('sets pipeline dithering', () => {
    controller.setPipelineDithering(0.6);
    expect(controller.graphics.pipelineDithering).toBe(0.6);
    expect(calls).toContain('setPipelineDithering(0.6)');
  });

  it('sets pipeline colour bits and clamps to 1..8', () => {
    controller.setPipelineColorBits(6);
    expect(controller.graphics.pipelineColorBits).toBe(6);
    expect(calls).toContain('setPipelineColorBits(6)');

    controller.setPipelineColorBits(0);
    expect(controller.graphics.pipelineColorBits).toBe(1);

    controller.setPipelineColorBits(9);
    expect(controller.graphics.pipelineColorBits).toBe(8);
  });

  // ── Crunchy look ───────────────────────────────────────────────────────

  it('sets crunchy pixel size', () => {
    controller.setCrunchyPixelSize(4);
    expect(controller.graphics.crunchyPixelSize).toBe(4);
    expect(calls).toContain('setCrunchySettings({"pixelSize":4})');
  });

  it('sets crunchy colour bits', () => {
    controller.setCrunchyColorBits(7);
    expect(controller.graphics.crunchyColorBits).toBe(7);
    expect(calls).toContain('setCrunchySettings({"colorBits":7})');
  });

  it('sets crunchy dither strength', () => {
    controller.setCrunchyDitherStrength(0.25);
    expect(controller.graphics.crunchyDitherStrength).toBe(0.25);
    expect(calls).toContain('setCrunchySettings({"ditherStrength":0.25})');
  });

  // ── Adaptive quality ───────────────────────────────────────────────────

  it('toggles adaptive quality', () => {
    controller.toggleAdaptiveQuality();
    expect(controller.graphics.adaptiveQuality).toBe(false);
    expect(calls).toContain('setAdaptiveQualityEnabled(false)');
  });

  it('sets manual resolution scale and releases to null', () => {
    controller.setManualResolutionScale(0.5);
    expect(controller.graphics.manualResolutionScale).toBe(0.5);
    expect(calls).toContain('setManualResolutionScale(0.5)');

    controller.setManualResolutionScale(null);
    expect(controller.graphics.manualResolutionScale).toBeNull();
    expect(calls).toContain('setManualResolutionScale(null)');
  });

  // ── SSAO ───────────────────────────────────────────────────────────────

  it('sets SSAO radius, strength, bias, samples, blur passes', () => {
    controller.setSSAORadius(1.0);
    expect(controller.graphics.ssaoRadius).toBe(1.0);

    controller.setSSAOStrength(1.5);
    expect(controller.graphics.ssaoStrength).toBe(1.5);

    controller.setSSAOBias(0.05);
    expect(controller.graphics.ssaoBias).toBe(0.05);

    controller.setSSAOSamples(32);
    expect(controller.graphics.ssaoSamples).toBe(32);

    controller.setSSAOBlurPasses(4);
    expect(controller.graphics.ssaoBlurPasses).toBe(4);
  });

  // ── Depth of Field ─────────────────────────────────────────────────────

  it('toggles depth of field', () => {
    controller.toggleDepthOfField();
    expect(controller.graphics.depthOfField).toBe(true);
    expect(calls).toContain('setDepthOfFieldEnabled(true)');
  });

  it('sets DoF parameters', () => {
    controller.setDOFFocusDistance(15);
    expect(controller.graphics.dofFocusDistance).toBe(15);

    controller.setDOFAperture(4);
    expect(controller.graphics.dofAperture).toBe(4);

    controller.setDOFFocalLength(85);
    expect(controller.graphics.dofFocalLength).toBe(85);

    controller.setDOFMaxBlurRadius(12);
    expect(controller.graphics.dofMaxBlurRadius).toBe(12);

    controller.setDOFBlurPasses(3);
    expect(controller.graphics.dofBlurPasses).toBe(3);
  });

  // ── Post-processing / Bloom / Tone mapping ─────────────────────────────

  it('toggles post-processing pipeline', () => {
    controller.togglePostProcess();
    expect(controller.graphics.postProcess).toBe(true);
    expect(calls).toContain('setPostProcessEnabled(true)');
  });

  it('toggles bloom', () => {
    controller.toggleBloom();
    expect(controller.graphics.bloom).toBe(true);
    expect(calls).toContain('setBloomEnabled(true)');
  });

  it('sets bloom threshold and intensity', () => {
    controller.setBloomThreshold(1.0);
    expect(controller.graphics.bloomThreshold).toBe(1.0);

    controller.setBloomIntensity(2.0);
    expect(controller.graphics.bloomIntensity).toBe(2.0);
  });

  it('sets exposure, saturation, contrast, vignette', () => {
    controller.setExposure(1.5);
    expect(controller.graphics.exposure).toBe(1.5);

    controller.setSaturation(1.2);
    expect(controller.graphics.saturation).toBe(1.2);

    controller.setContrast(0.8);
    expect(controller.graphics.contrast).toBe(0.8);

    controller.setPostProcessVignette(0.6);
    expect(controller.graphics.postProcessVignette).toBe(0.6);
  });

  // ── Volumetric Fog ─────────────────────────────────────────────────────

  it('toggles volumetric fog', () => {
    controller.toggleVolumetricFog();
    expect(controller.graphics.volumetricFog).toBe(true);
    expect(calls).toContain('setVolumetricFogEnabled(true)');
  });

  it('sets volumetric fog parameters', () => {
    controller.setVolumetricFogDensity(0.1);
    expect(controller.graphics.volumetricFogDensity).toBe(0.1);

    controller.setVolumetricFogHeightScale(30);
    expect(controller.graphics.volumetricFogHeightScale).toBe(30);

    controller.setVolumetricFogDistanceScale(200);
    expect(controller.graphics.volumetricFogDistanceScale).toBe(200);

    controller.setVolumetricFogColor(0xff0000);
    expect(controller.graphics.volumetricFogColor).toBe(0xff0000);
  });

  // ── Cascaded Shadows ───────────────────────────────────────────────────

  it('toggles cascaded shadows', () => {
    controller.toggleCascadedShadows();
    expect(controller.graphics.cascadedShadows).toBe(true);
    expect(calls).toContain('setCascadedShadowsEnabled(true)');
  });

  // ── Screen Space Weather ───────────────────────────────────────────────

  it('toggles screen-space weather', () => {
    controller.toggleScreenSpaceWeather();
    expect(controller.graphics.screenSpaceWeather).toBe(true);
    expect(calls).toContain('setScreenSpaceWeatherEnabled(true)');
  });

  it('sets weather type and intensity', () => {
    controller.setWeatherType('snow');
    expect(controller.graphics.weatherType).toBe('snow');
    expect(calls).toContain('setWeatherType(snow)');

    controller.setWeatherIntensity(0.75);
    expect(controller.graphics.weatherIntensity).toBe(0.75);
  });

  // ── refreshGraphicsState ───────────────────────────────────────────────

  it('refreshGraphicsState reads back live values from owning systems', () => {
    const { deps } = graphicsDeps({
      getGraphicsLook: () => 'crunchy' as RenderLook,
      getPostProcessingEnabled: () => true,
      getFogEnabled: () => false,
      getLightingEnabled: () => true,
      getCameraEffectsEnabled: () => false,
      getPipelineEnabled: () => true,
      getFilmGrainIntensity: () => 0.4,
      getVignetteIntensity: () => 0.2,
      getPipelineFogIntensity: () => 0.1,
      getPipelineDithering: () => 0.3,
      getPipelineColorBits: () => 5,
      getCrunchySettings: () => ({ pixelSize: 4, colorBits: 6, ditherStrength: 0.15 }),
      getAdaptiveQualityEnabled: () => false,
      getManualResolutionScale: () => 0.75,
      getSSAOEnabled: () => true,
      getSSAORadius: () => 0.8,
      getSSAOStrength: () => 1.2,
      getSSAOBias: () => 0.03,
      getSSAOSamples: () => 24,
      getSSAOBlurPasses: () => 3,
      getDepthOfFieldEnabled: () => true,
      getDOFFocusDistance: () => 12,
      getDOFAperture: () => 2.8,
      getDOFFocalLength: () => 50,
      getDOFMaxBlurRadius: () => 8,
      getDOFBlurPasses: () => 2,
      getPostProcessEnabled: () => true,
      getBloomEnabled: () => false,
      getBloomThreshold: () => 0.9,
      getBloomIntensity: () => 1.1,
      getExposure: () => 1.0,
      getSaturation: () => 1.0,
      getContrast: () => 1.0,
      getPostProcessVignette: () => 0.4,
      getVolumetricFogEnabled: () => false,
      getVolumetricFogDensity: () => 0.05,
      getVolumetricFogHeightScale: () => 20,
      getVolumetricFogDistanceScale: () => 100,
      getVolumetricFogColor: () => 0x8899aa,
      getCascadedShadowsEnabled: () => false,
      getScreenSpaceWeatherEnabled: () => false,
      getWeatherType: () => 'clear',
      getWeatherIntensity: () => 1,
    });
    const c = new AdminPanelController(deps);
    c.refreshGraphicsState();

    expect(c.graphics.look).toBe('crunchy');
    expect(c.graphics.postProcessing).toBe(true);
    expect(c.graphics.fog).toBe(false);
    expect(c.graphics.lighting).toBe(true);
    expect(c.graphics.cameraEffects).toBe(false);
    expect(c.graphics.pipeline).toBe(true);
    expect(c.graphics.filmGrain).toBe(0.4);
    expect(c.graphics.vignette).toBe(0.2);
    expect(c.graphics.pipelineFog).toBe(0.1);
    expect(c.graphics.pipelineDithering).toBe(0.3);
    expect(c.graphics.pipelineColorBits).toBe(5);
    expect(c.graphics.crunchyPixelSize).toBe(4);
    expect(c.graphics.crunchyColorBits).toBe(6);
    expect(c.graphics.crunchyDitherStrength).toBe(0.15);
    expect(c.graphics.adaptiveQuality).toBe(false);
    expect(c.graphics.manualResolutionScale).toBe(0.75);
    expect(c.graphics.ssao).toBe(true);
    expect(c.graphics.ssaoRadius).toBe(0.8);
    expect(c.graphics.ssaoStrength).toBe(1.2);
    expect(c.graphics.ssaoBias).toBe(0.03);
    expect(c.graphics.ssaoSamples).toBe(24);
    expect(c.graphics.ssaoBlurPasses).toBe(3);
    expect(c.graphics.depthOfField).toBe(true);
    expect(c.graphics.dofFocusDistance).toBe(12);
    expect(c.graphics.dofAperture).toBe(2.8);
    expect(c.graphics.dofFocalLength).toBe(50);
    expect(c.graphics.dofMaxBlurRadius).toBe(8);
    expect(c.graphics.dofBlurPasses).toBe(2);
    expect(c.graphics.postProcess).toBe(true);
    expect(c.graphics.bloom).toBe(false);
    expect(c.graphics.bloomThreshold).toBe(0.9);
    expect(c.graphics.bloomIntensity).toBe(1.1);
    expect(c.graphics.exposure).toBe(1.0);
    expect(c.graphics.saturation).toBe(1.0);
    expect(c.graphics.contrast).toBe(1.0);
    expect(c.graphics.postProcessVignette).toBe(0.4);
    expect(c.graphics.volumetricFog).toBe(false);
    expect(c.graphics.volumetricFogDensity).toBe(0.05);
    expect(c.graphics.volumetricFogHeightScale).toBe(20);
    expect(c.graphics.volumetricFogDistanceScale).toBe(100);
    expect(c.graphics.volumetricFogColor).toBe(0x8899aa);
    expect(c.graphics.cascadedShadows).toBe(false);
    expect(c.graphics.screenSpaceWeather).toBe(false);
    expect(c.graphics.weatherType).toBe('clear');
    expect(c.graphics.weatherIntensity).toBe(1);
    c.dispose?.();
  });

  it('refreshGraphicsState leaves mirrored state untouched when dep returns null', () => {
    const { deps } = graphicsDeps({
      getGraphicsLook: () => null,
      getPostProcessingEnabled: () => null,
      getCrunchySettings: () => null,
      getAdaptiveQualityEnabled: () => null,
      getManualResolutionScale: () => null,
    });
    const c = new AdminPanelController(deps);
    const before = { ...c.graphics };
    c.refreshGraphicsState();
    expect(c.graphics).toEqual(before);
    c.dispose?.();
  });

  // ── Tab registration ───────────────────────────────────────────────────

  it('registers graphics as a valid AdminTabId', () => {
    const tab: AdminTabId = 'graphics';
    expect(tab).toBe('graphics');
  });
});
