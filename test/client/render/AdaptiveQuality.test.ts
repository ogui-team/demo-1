// @vitest-environment happy-dom

/**
 * The adaptive-quality loop: its bounds, its hysteresis, and the wiring that
 * makes it run at all.
 *
 * WHY THESE PROPERTIES ARE ASSERTED AND NOT ASSUMED
 * -------------------------------------------------
 * A feedback loop is the one piece of engine code that can be WRONG while
 * looking right: it runs, it produces numbers, the picture changes, and the
 * only symptom is a machine that is at 15 FPS or a picture that is softer
 * than it needs to be. So each property is asserted here as a fact:
 *
 *   - the scale is BOUNDED, whatever the loop is fed;
 *   - the scale does not OSCILLATE at the target, nor when the frame time
 *     straddles it;
 *   - the loop does not read its own change as evidence about the machine;
 *   - the loop is actually WIRED to the render path, and a tier change
 *     actually reaches it.
 *
 * The last one is the "constructed is not wired" trap: a controller with
 * beautiful properties that nothing ever calls is a controller that has
 * never once adjusted a real picture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  AdaptiveResolutionController,
  DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS,
  PS1RenderingPipeline,
  RENDER_RESOLUTION_SCALE_BANDS,
  getActiveAdaptiveQualityState,
  registerActivePipeline,
  setActiveAdaptiveQualityEnabled,
  setActiveManualResolutionScale,
  unregisterActivePipeline,
} from '@engine/2-systems/render/PS1RenderingPipeline';
import { qualityTierController, type QualityTier } from '@engine/2-systems/render/QualityTier';
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets';

const TARGET = DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS.targetFrameMs;

/** Feed `frames` samples of `frameTimeMs` and collect the scales it chose. */
function feed(
  controller: AdaptiveResolutionController,
  frameTimeMs: number,
  frames: number,
): number[] {
  const chosen: number[] = [];
  for (let index = 0; index < frames; index += 1) {
    const next = controller.submit(frameTimeMs);
    if (next !== null) chosen.push(next);
  }
  return chosen;
}

// ─── The controller ──────────────────────────────────────────────────────

describe('the adaptive resolution controller', () => {
  it('keeps the scale inside its bounds whatever it is fed', () => {
    const slow = new AdaptiveResolutionController({ warmupFrames: 0, windowSize: 5, settleFrames: 0 });
    const slowSteps = feed(slow, 500, 500);
    expect(slowSteps.length).toBeGreaterThan(0);
    expect(slow.currentScale).toBe(slow.band.min);
    for (const step of slowSteps) {
      expect(step).toBeGreaterThanOrEqual(slow.band.min);
      expect(step).toBeLessThanOrEqual(slow.band.max);
    }

    // The fast case starts at the FLOOR, because a machine that is far under
    // budget only has somewhere to go if there is room to go.
    const fast = new AdaptiveResolutionController(
      { warmupFrames: 0, windowSize: 5, settleFrames: 0 },
      DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS.minScale,
    );
    const fastSteps = feed(fast, 0.5, 500);
    expect(fastSteps.length).toBeGreaterThan(0);
    expect(fast.currentScale).toBe(fast.band.max);
    for (const step of fastSteps) {
      expect(step).toBeGreaterThanOrEqual(fast.band.min);
      expect(step).toBeLessThanOrEqual(fast.band.max);
    }
  });

  it('does not move the scale at all while the machine is at its target', () => {
    const controller = new AdaptiveResolutionController({ warmupFrames: 0 });
    for (let index = 0; index < 1000; index += 1) {
      expect(controller.submit(TARGET)).toBeNull();
    }
    expect(controller.changeCount).toBe(0);
    expect(controller.currentScale).toBe(controller.band.max);
  });

  it('does not flip back and forth when the frame time straddles the target', () => {
    // The alternating pattern is the shape that makes a loop with no
    // hysteresis hunt: half the window is over budget and half is under it,
    // so a loop that reacts to a single frame walks the scale up and down
    // forever. The MEDIAN of the window sits between the two, inside the
    // deadband, and the loop does nothing.
    const controller = new AdaptiveResolutionController({ warmupFrames: 0 });
    for (let index = 0; index < 1000; index += 1) {
      controller.submit(index % 2 === 0 ? TARGET * 1.2 : TARGET * 0.85);
    }
    expect(controller.changeCount).toBe(0);
  });

  it('steps down while the machine is over budget, and the steps are monotone', () => {
    const controller = new AdaptiveResolutionController({ warmupFrames: 0, windowSize: 10, settleFrames: 0 });
    const steps = feed(controller, 100, 2000);
    expect(steps.length).toBeGreaterThan(0);
    expect(controller.currentScale).toBe(controller.band.min);
    for (let index = 1; index < steps.length; index += 1) {
      // A scale that goes UP while the machine is far too slow is the loop
      // arguing with itself.
      expect(steps[index]).toBeLessThan(steps[index - 1]);
    }
  });

  it('ignores the frames right after a change, so a change cannot feed itself', () => {
    const settleFrames = 4;
    const controller = new AdaptiveResolutionController({ warmupFrames: 0, windowSize: 5, settleFrames });
    expect(controller.submit(100)).toBeNull();
    let changed = false;
    for (let index = 0; index < 5; index += 1) {
      changed = controller.submit(100) !== null || changed;
    }
    expect(changed).toBe(true);

    const scaleAfterChange = controller.currentScale;
    // The frames right after a change carry the change's own cost — the
    // offscreen buffers were rebuilt — and reading that as evidence is how a
    // loop walks itself to the floor.
    for (let index = 0; index < settleFrames; index += 1) {
      expect(controller.submit(100)).toBeNull();
    }
    expect(controller.currentScale).toBe(scaleAfterChange);
  });

  it('ignores the first frames, so a shader compile is not read as a slow machine', () => {
    const warmupFrames = 30;
    const controller = new AdaptiveResolutionController({ warmupFrames, windowSize: 5 });
    for (let index = 0; index < warmupFrames; index += 1) {
      expect(controller.submit(500)).toBeNull();
    }
    expect(controller.changeCount).toBe(0);
    let changed = false;
    for (let index = 0; index < 5; index += 1) {
      changed = controller.submit(500) !== null || changed;
    }
    expect(changed).toBe(true);
  });

  it('decides from a full window, never from a partial one', () => {
    const windowSize = 10;
    const controller = new AdaptiveResolutionController({ warmupFrames: 0, windowSize });
    for (let index = 0; index < windowSize - 1; index += 1) {
      expect(controller.submit(500)).toBeNull();
    }
    expect(controller.submit(500)).not.toBeNull();
  });

  it('ships a deadband, a settle window and a warm-up, so the shipped loop cannot hunt', () => {
    // The three mechanisms are proven one at a time above, with the values
    // spelled out so each test can fail for its own reason. This one pins the
    // SHIPPED configuration: the mechanisms exist, but a default of zero
    // would switch one of them off for every player.
    const options = DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS;
    // The deadband: a machine at its target must not be moved, and a machine
    // that straddles the target must not be hunted.
    expect(options.upgradeRatio).toBeLessThan(1);
    expect(options.downgradeRatio).toBeGreaterThan(1);
    expect(options.upgradeRatio).toBeLessThan(options.downgradeRatio);
    // The settle window: the change's own cost must not be read as evidence
    // about the machine.
    expect(options.settleFrames).toBeGreaterThan(0);
    // The warm-up: the first frames of a session compile shaders.
    expect(options.warmupFrames).toBeGreaterThan(0);
    // A decision is made from more than one frame.
    expect(options.windowSize).toBeGreaterThan(1);
  });

  it('takes the scale back into the band when the band moves', () => {
    const controller = new AdaptiveResolutionController({ warmupFrames: 0 }, 0.8);
    // A band the scale is already inside changes nothing.
    expect(controller.setBand(0.5, 1.0)).toBeNull();
    expect(controller.currentScale).toBe(0.8);
    // A band it is outside of pulls it in.
    const moved = controller.setBand(0.3, 0.4);
    expect(moved).not.toBeNull();
    expect(controller.currentScale).toBeGreaterThanOrEqual(0.3);
    expect(controller.currentScale).toBeLessThanOrEqual(0.4);
  });

  it('cannot be moved outside the shared budget bounds by a band', () => {
    const controller = new AdaptiveResolutionController({ warmupFrames: 0 }, 0.5);
    controller.setBand(0.01, 0.02);
    // The absolute floor wins: a band cannot offer a scale the budget does
    // not allow.
    expect(controller.currentScale).toBeGreaterThanOrEqual(
      RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale,
    );
    expect(controller.band.min).toBeGreaterThanOrEqual(
      RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale,
    );
    expect(controller.band.max).toBeLessThanOrEqual(
      RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale,
    );
  });
});

// ─── The tier's band ─────────────────────────────────────────────────────

describe('the quality tier band', () => {
  it('sits inside the shared budget bounds, for every tier', () => {
    const tiers: QualityTier[] = ['low', 'medium', 'high'];
    for (const tier of tiers) {
      const band = RENDER_RESOLUTION_SCALE_BANDS[tier];
      expect(band.min).toBeGreaterThanOrEqual(RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale);
      expect(band.max).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale);
      expect(band.min).toBeLessThan(band.max);
    }
  });

  it('orders the tiers: a higher tier allows a higher scale', () => {
    expect(RENDER_RESOLUTION_SCALE_BANDS.low.max)
      .toBeLessThanOrEqual(RENDER_RESOLUTION_SCALE_BANDS.medium.max);
    expect(RENDER_RESOLUTION_SCALE_BANDS.medium.max)
      .toBeLessThanOrEqual(RENDER_RESOLUTION_SCALE_BANDS.high.max);
  });
});

// ─── The pipeline ───────────────────────────────────────────────────────

interface StubRenderer extends THREE.WebGLRenderer {
  /** The draw calls the stub reports per `render()` call. */
  stubCallsPerRender: number;
}

function createStubRenderer(callsPerRender = 1): StubRenderer {
  const info = {
    autoReset: true,
    render: { calls: 0, triangles: 0, frame: 0, points: 0, lines: 0 },
    programs: [],
    memory: { geometries: 0, textures: 0 },
    reset(): void {
      this.render.calls = 0;
      this.render.triangles = 0;
    },
  };
  const renderer = {
    info,
    autoClear: true,
    stubCallsPerRender: callsPerRender,
    getRenderTarget: () => null,
    setRenderTarget: () => undefined,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1920, 1080),
    clear: () => undefined,
    clearDepth: () => undefined,
    render: () => {
      info.render.calls += callsPerRender;
      info.render.triangles += callsPerRender * 2;
    },
  };
  return renderer as unknown as StubRenderer;
}

describe('the pipeline drives the loop', () => {
  let clock = 0;
  let renderer: StubRenderer;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  const pipelines: PS1RenderingPipeline[] = [];

  function makePipeline(scale = 0.6): PS1RenderingPipeline {
    const pipeline = new PS1RenderingPipeline(renderer, scene, camera, { internalResolutionScale: scale });
    pipelines.push(pipeline);
    return pipeline;
  }

  beforeEach(() => {
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    renderer = createStubRenderer();
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 2, 5);
    camera.updateMatrixWorld(true);
    scene.add(camera);
    // The band tests set the tier to 'low'/'high' and, if one ran before this
    // describe without its own reset, the pipeline under test adopted THAT
    // tier's band at construction — the scale then sank to the LOW band's
    // floor (0.328) and this case failed on a threshold it never chose.
    // The pipeline reads the CURRENT tier at construction; pin it here.
    qualityTierController.setTier('medium');
  });

  afterEach(() => {
    for (const pipeline of pipelines.splice(0)) {
      pipeline.destroy();
    }
    unregisterActivePipeline(pipelines[0]);
    qualityTierController.setTier('medium');
    vi.restoreAllMocks();
  });

  it('lowers the scale when the frames are slow, through the render path', () => {
    const pipeline = makePipeline(0.6);
    const before = pipeline.getConfig().internalResolutionScale;
    // 200 frames of 100 ms: the machine is far over budget.
    for (let index = 0; index < 200; index += 1) {
      clock += 100;
      pipeline.render();
    }
    const after = pipeline.getConfig().internalResolutionScale;
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThanOrEqual(RENDER_RESOLUTION_SCALE_BANDS.medium.min);
  });

  it('leaves the scale alone when the frames are on budget', () => {
    const pipeline = makePipeline(0.6);
    for (let index = 0; index < 200; index += 1) {
      clock += TARGET;
      pipeline.render();
    }
    expect(pipeline.getConfig().internalResolutionScale).toBe(0.6);
  });

  it('ignores a frame that is really a pause', () => {
    const pipeline = makePipeline(0.6);
    // The tab was hidden for two seconds. That is not a slow frame.
    clock += 2000;
    pipeline.render();
    for (let index = 0; index < 200; index += 1) {
      clock += TARGET;
      pipeline.render();
    }
    expect(pipeline.getConfig().internalResolutionScale).toBe(0.6);
  });

  it('leaves a pinned scale alone, however slow the frames are', () => {
    const pipeline = makePipeline(0.6);
    expect(pipeline.setManualResolutionScale(0.45)).toBe(true);
    for (let index = 0; index < 200; index += 1) {
      clock += 100;
      pipeline.render();
    }
    expect(pipeline.getConfig().internalResolutionScale).toBe(0.45);
  });

  it('yields the scale to an override and takes it back once the scene settles', () => {
    const pipeline = makePipeline(0.6);
    pipeline.applyOverrides({ internalResolutionScale: 0.9 });
    expect(pipeline.getConfig().internalResolutionScale).toBe(0.9);
    // While the override holds the scale, the loop must not fight it: a
    // benchmark measures a rung, and a loop that rewrites the rung measures
    // something else.
    for (let index = 0; index < 60; index += 1) {
      clock += 100;
      pipeline.render();
    }
    expect(pipeline.getConfig().internalResolutionScale).toBe(0.9);
    // And after the scene settles, the loop takes the scale back.
    for (let index = 0; index < 400; index += 1) {
      clock += 100;
      pipeline.render();
    }
    expect(pipeline.getConfig().internalResolutionScale).toBeLessThan(0.9);
  });

  it('pulls the scale into the tier band when the tier changes', () => {
    qualityTierController.setTier('low');
    const pipeline = makePipeline(0.8);
    expect(pipeline.getConfig().internalResolutionScale)
      .toBeLessThanOrEqual(RENDER_RESOLUTION_SCALE_BANDS.low.max);
    expect(pipeline.getConfig().internalResolutionScale)
      .toBeGreaterThanOrEqual(RENDER_RESOLUTION_SCALE_BANDS.low.min);
  });

  it('reports its state to a settings panel that reads it', () => {
    const pipeline = makePipeline(0.6);
    registerActivePipeline(pipeline);
    const state = getActiveAdaptiveQualityState();
    expect(state).not.toBeNull();
    expect(state?.tier).toBe('medium');
    expect(state?.scale).toBe(0.6);
    expect(state?.targetFrameMs).toBe(RENDER_PERFORMANCE_BUDGETS.targetFrameMs);
    expect(state?.minScale).toBe(RENDER_RESOLUTION_SCALE_BANDS.medium.min);
    expect(state?.maxScale).toBe(RENDER_RESOLUTION_SCALE_BANDS.medium.max);

    expect(setActiveManualResolutionScale(0.45)).toBe(true);
    expect(getActiveAdaptiveQualityState()?.scale).toBe(0.45);
    expect(setActiveManualResolutionScale(null)).toBe(true);
    expect(getActiveAdaptiveQualityState()?.authority).toBe('auto');

    expect(setActiveAdaptiveQualityEnabled(false)).toBe(true);
    expect(getActiveAdaptiveQualityState()?.enabled).toBe(false);
    expect(setActiveAdaptiveQualityEnabled(true)).toBe(true);
    expect(getActiveAdaptiveQualityState()?.enabled).toBe(true);
    unregisterActivePipeline(pipeline);
  });
});
