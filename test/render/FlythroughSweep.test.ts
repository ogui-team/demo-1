// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  estimateTriangleCount,
  estimateVertexBytes,
  MAX_VERTEX_BYTES,
  metresPerVertex,
  scaledPeakMetres,
  showcaseWorldScale,
  terrainTriangleCount,
  SHOWCASE_REFERENCE_METRES,
  SHOWCASE_REFERENCE_PEAK_METRES,
  type ShowcaseLoadConfig,
} from '@engine/2-systems/render/cinematic/ShowcaseLoad';
import {
  FlythroughSweep,
  type FlythroughSweepHost,
  type SweepResult,
  type SweepRung,
  type SweepSample,
} from '@engine/2-systems/render/cinematic/FlythroughSweep';
import { PIPELINE_RUNGS, type PipelinePreset } from '@engine/2-systems/render/cinematic/PipelinePresets';

/**
 * The benchmark's own bookkeeping, with no WebGL involved.
 *
 * `FlythroughSweep` is deliberately free of three.js so that this is possible.
 * A benchmark whose state machine is wrong reports plausible-looking numbers, and
 * nothing about it fails loudly — so the warmup/sample/record boundaries and the
 * median are pinned here rather than discovered by reading a table and wondering
 * whether it means anything.
 *
 * The WebGL timer itself cannot be tested this way and is not pretending to be:
 * it is a thin wrapper over a driver API whose failure modes (context loss,
 * disjoint timers) are only reachable on real hardware.
 */

const BASE: ShowcaseLoadConfig = {
  sizeMetres: 12288,
  segments: 600,
  rockCount: 9000,
  treeCount: 2600,
  peakMetres: scaledPeakMetres(12288),
};

/** Byte budget attached to every geometry rung, as `GEOMETRY_RUNGS` does. */
const BUDGET = MAX_VERTEX_BYTES;

/**
 * A host that reports a scripted GPU cost per frame and records every load the
 * sweep applied.
 */
function makeHost(gpuMsFor: (index: number) => number): {
  host: FlythroughSweepHost<ShowcaseLoadConfig>;
  applied: ShowcaseLoadConfig[];
} {
  const applied: ShowcaseLoadConfig[] = [];
  let sampleIndex = 0;
  return {
    applied,
    host: {
      applyRung: (config) => {
        applied.push(config);
      },
      estimateRungBytes: (config) => estimateVertexBytes(config),
      sample: (): SweepSample => {
        const gpuMs = gpuMsFor(sampleIndex);
        sampleIndex += 1;
        return {
          triangleCount: 100_000,
          drawCallCount: 6,
          gpuMs,
          gpuSupported: true,
          gpuReason: '',
          impliedFps: gpuMs > 0 ? 1000 / gpuMs : -1,
          observedFps: 60,
          cpuMs: 2.4,
          heapMB: 42,
        };
      },
    },
  };
}

/** Describe a rung the way the camera system does. Output is not asserted. */
function describeRung(_config: ShowcaseLoadConfig, result: SweepResult<ShowcaseLoadConfig>): string {
  return `${result.triangleCount} tris / ${result.drawCallCount} draws`;
}

/** A geometry rung, with the byte budget the real ladder attaches. */
function rung(label: string, config: ShowcaseLoadConfig, maxBytes = BUDGET): SweepRung<ShowcaseLoadConfig> {
  return { label, config, maxBytes };
}

function makeSweep(
  host: FlythroughSweepHost<ShowcaseLoadConfig>,
  rungs: ReadonlyArray<SweepRung<ShowcaseLoadConfig>>,
): FlythroughSweep<ShowcaseLoadConfig> {
  return new FlythroughSweep<ShowcaseLoadConfig>(host, rungs, describeRung);
}

/** Drive a sweep until it finishes, or fail if it will not. */
function runToCompletion(sweep: FlythroughSweep<ShowcaseLoadConfig>, maxFrames = 3000): number {
  let frames = 0;
  while (sweep.isRunning() && frames < maxFrames) {
    sweep.update();
    frames += 1;
  }
  return frames;
}

describe('ShowcaseLoad', () => {
  it('triangle count is the grid squared, plus the per-instance cost', () => {
    expect(terrainTriangleCount(224)).toBe(224 * 224 * 2);
    expect(terrainTriangleCount(8)).toBe(8 * 8 * 2);
    expect(estimateTriangleCount(BASE)).toBe(600 * 600 * 2 + 9000 * 20 + 2600 * 32);
  });

  it('metres-per-vertex is the figure that decides affordability', () => {
    expect(metresPerVertex(SHOWCASE_REFERENCE_METRES, 224)).toBeCloseTo(20.57, 2);
    // Same detail over ten times the field: a hundred times the triangles.
    expect(metresPerVertex(SHOWCASE_REFERENCE_METRES * 10, 2240)).toBeCloseTo(20.57, 2);
    expect(terrainTriangleCount(2240)).toBe(100 * terrainTriangleCount(224));
  });

  it('relief and shot distances scale WITH the field, or a big world looks flat', () => {
    // The bug this pins: a 49 km field with 340 m of mountains. The terrain is
    // technically bigger and reads as a flat plain, which is why `peakMetres`
    // travels in the load config at all.
    expect(scaledPeakMetres(SHOWCASE_REFERENCE_METRES)).toBe(SHOWCASE_REFERENCE_PEAK_METRES);

    // Asserted as a RATIO, not as a hand-multiplied number. The first version of
    // this wrote `PEAK * 10` for the 49 km field and failed with 3627 against
    // 3400 — because 49 152 is 10.67x the reference, not 10x. The function was
    // right and the expectation was an unmultiplied coincidence that happened to
    // look like an assertion.
    for (const size of [8192, 12288, 24576, 49152]) {
      expect(scaledPeakMetres(size)).toBe(Math.round(
        SHOWCASE_REFERENCE_PEAK_METRES * (size / SHOWCASE_REFERENCE_METRES),
      ));
    }
    expect(scaledPeakMetres(12288)).toBeGreaterThan(SHOWCASE_REFERENCE_PEAK_METRES * 2);

    // World scale is the shot-distance multiplier, and it is the same quantity
    // the camera system passes to the track builder for BOTH axes.
    expect(showcaseWorldScale(BASE)).toBeCloseTo(12288 / SHOWCASE_REFERENCE_METRES, 6);
    // At the reference size the multiplier is exactly 1 — the authored shot.
    expect(showcaseWorldScale({
      ...BASE,
      sizeMetres: SHOWCASE_REFERENCE_METRES,
      segments: 224,
    })).toBe(1);
  });

  it('vertex bytes switch to 32-bit indices above 65 535 vertices per axis', () => {
    const small = estimateVertexBytes({ ...BASE, segments: 200 });
    const large = estimateVertexBytes({ ...BASE, segments: 400 });
    // 401x401 = 160 801 vertices, past the 16-bit limit, so indices double in
    // width. A growth rate near 4x would mean the switch was missed.
    expect(large).toBeGreaterThan(small * 3);
    expect(large).toBeLessThan(small * 5);
  });

  it('instance buffers are counted, not treated as free', () => {
    const withoutInstances = estimateVertexBytes({ ...BASE, rockCount: 0, treeCount: 0 });
    const withInstances = estimateVertexBytes(BASE);
    expect(withInstances - withoutInstances).toBe((9000 + 2600 * 2) * 16 * 4);
  });

  it('the 49 km field at full detail is genuinely over the single-mesh budget', () => {
    // This is the finding, so it is pinned: if a change to the estimate or the
    // budget made this fit, the sweep would stop reporting that a 49 km world
    // cannot be one draw call.
    const fortyNineKm: ShowcaseLoadConfig = {
      sizeMetres: 49152,
      segments: 2400,
      rockCount: 144000,
      treeCount: 41600,
      peakMetres: scaledPeakMetres(49152),
    };
    expect(estimateVertexBytes(fortyNineKm)).toBeGreaterThan(MAX_VERTEX_BYTES);
    // And the 24 km rung the sweep does run, comfortably fits.
    expect(estimateVertexBytes({ ...fortyNineKm, sizeMetres: 24576, segments: 1200, rockCount: 36000, treeCount: 10400 }))
      .toBeLessThan(MAX_VERTEX_BYTES);
  });
});

describe('FlythroughSweep', () => {
  beforeEach(() => {
    // The sweep is chatty by design — the console IS its report. Silenced here so
    // a green run is not buried under nine lines of table.
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'table').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('applies the configuration once, then measures it', () => {
    const { host, applied } = makeHost(() => 8);
    const sweep = makeSweep(host, [rung('only', BASE)]);

    sweep.start();
    // Applied immediately at start, not after the warmup: the whole point of the
    // warmup window is to measure THIS configuration once it is on screen.
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual(BASE);

    const frames = runToCompletion(sweep);
    // Warmup plus sampling, and strictly more than one frame either way.
    expect(frames).toBeGreaterThan(45);
    expect(applied).toHaveLength(1);
    expect(sweep.isRunning()).toBe(false);
    expect(sweep.progress).toBe(1);
  });

  it('records the MEDIAN of the sample window, not the mean or the last one', () => {
    // Alternating 10 and 20 over an even sample count: mean and last are both 20,
    // the median is exactly 15. This is the assertion that distinguishes a
    // benchmark from a random-number generator with a table at the end.
    const { host } = makeHost((index) => (index % 2 === 0 ? 10 : 20));
    const sweep = makeSweep(host, [rung('median', BASE)]);

    sweep.start();
    runToCompletion(sweep);

    const results = sweep.getResults();
    expect(results).toHaveLength(1);
    expect(results[0].medianGpuMs).toBeCloseTo(15, 6);
    expect(results[0].impliedFps).toBeCloseTo(1000 / 15, 3);
    expect(results[0].medianCpuMs).toBeCloseTo(2.4, 6);
    expect(results[0].skippedReason).toBe('');
  });

  it('discards disjointed samples instead of averaging them in', () => {
    // A reading of 0 with the timer supported means "the GPU was busy elsewhere",
    // not "the GPU was free". Averaging a 0 in would drag the result toward a
    // number that never happened.
    let index = 0;
    const { host } = makeHost(() => (index++ % 3 === 0 ? 0 : 12));
    const sweep = makeSweep(host, [rung('disjoint', BASE)]);

    sweep.start();
    runToCompletion(sweep);

    const results = sweep.getResults();
    expect(results).toHaveLength(1);
    expect(results[0].medianGpuMs).toBeCloseTo(12, 6);
    expect(results[0].discarded).toBeGreaterThan(0);
  });

  it('skips an over-budget rung, records why, and does not build it', () => {
    const { host, applied } = makeHost(() => 5);
    const sweep = makeSweep(host, [
      rung('fits', BASE),
      rung('too big', { ...BASE, sizeMetres: 49152, segments: 2400 }),
      rung('also fits', { ...BASE, segments: 800 }),
    ]);

    sweep.start();
    runToCompletion(sweep);

    // Only the two affordable rungs were ever handed to the builder.
    expect(applied).toHaveLength(2);
    expect(applied.map((config) => config.segments)).toEqual([600, 800]);

    const skipped = sweep.getResults().find((result) => result.label === 'too big');
    expect(skipped).toBeDefined();
    expect(skipped?.skippedReason).not.toBe('');
    expect(skipped?.medianGpuMs).toBe(-1);

    // And the ladder still completed rather than stalling on the skip.
    expect(sweep.isRunning()).toBe(false);
    expect(sweep.getResults()).toHaveLength(3);
  });

  it('a rung with no budget is never skipped, however large', () => {
    // The pipeline ladder owns no geometry, so `maxBytes: 0` means "no limit".
    // Without this a budget of zero would read as "reject everything", which is
    // the opposite of what the default means.
    const huge: ShowcaseLoadConfig = { ...BASE, sizeMetres: 49152, segments: 2400 };
    expect(estimateVertexBytes(huge)).toBeGreaterThan(MAX_VERTEX_BYTES);

    const { host, applied } = makeHost(() => 5);
    const sweep = makeSweep(host, [rung('unbounded', huge, 0)]);
    sweep.start();
    runToCompletion(sweep);

    expect(applied).toHaveLength(1);
    expect(sweep.getResults()[0].skippedReason).toBe('');
  });

  it('cancel() stops the run and banks nothing from the unfinished rung', () => {
    const { host, applied } = makeHost(() => 9);
    const sweep = makeSweep(host, [rung('only', BASE)]);

    sweep.start();
    for (let frame = 0; frame < 10; frame += 1) sweep.update();
    expect(applied).toHaveLength(1);
    expect(sweep.isRunning()).toBe(true);

    sweep.cancel();
    expect(sweep.isRunning()).toBe(false);
    expect(sweep.getResults()).toHaveLength(0);

    // Further ticks must be inert — a cancelled sweep that kept rebuilding
    // geometry would be worse than one that never started.
    for (let frame = 0; frame < 50; frame += 1) sweep.update();
    expect(applied).toHaveLength(1);
    expect(sweep.getResults()).toHaveLength(0);
  });

  it('a restart clears the previous run', () => {
    const { host } = makeHost(() => 7);
    const sweep = makeSweep(host, [rung('only', BASE)]);

    sweep.start();
    runToCompletion(sweep);
    expect(sweep.getResults()).toHaveLength(1);

    sweep.start();
    expect(sweep.getResults()).toHaveLength(0);
    runToCompletion(sweep);
    expect(sweep.getResults()).toHaveLength(1);
  });

  it('reports the rung position without needing results to exist yet', () => {
    const { host } = makeHost(() => 5);
    const sweep = makeSweep(host, [
      rung('a', BASE),
      rung('b', BASE),
      rung('c', BASE),
    ]);

    expect(sweep.currentRung).toBe(1);
    expect(sweep.totalRungs).toBe(3);
    expect(sweep.currentLabel).toBe('a');

    sweep.start();
    expect(sweep.currentRung).toBe(1);
    expect(sweep.progress).toBe(0);
    runToCompletion(sweep);
    expect(sweep.progress).toBe(1);
  });

  it('carries the shipped flag through to the result, normalised', () => {
    // `shipped` is a property of the RUNG, not of the settings it applies, and the
    // summary reports headroom from it. It first arrived on the result by way of a
    // spread of the rung, which also happened to put `label` and the config into
    // one flat shape that corresponded to nothing; then the config became a nested
    // field and the flag was silently left behind, with the summary's cast quietly
    // never matching. Hence a test.
    const { host } = makeHost(() => 5);
    const sweep = makeSweep(host, [
      { label: 'plain', config: BASE, maxBytes: BUDGET },
      { label: 'the one we ship', config: BASE, maxBytes: BUDGET, shipped: true },
    ]);
    sweep.start();
    runToCompletion(sweep);

    const results = sweep.getResults();
    expect(results.map((result) => result.label)).toEqual(['plain', 'the one we ship']);
    expect(results[0].shipped).toBe(false);
    expect(results[1].shipped).toBe(true);
    // The config is nested, so it cannot collide with the reporting fields.
    expect((results[1] as unknown as { config?: unknown }).config).toEqual(BASE);
    expect((results[1] as unknown as { label?: unknown; config?: unknown }).config).toEqual(BASE);
  });

  it('summarise refuses to name a knee when nothing was measured', () => {
    const { host } = makeHost(() => -1);
    const sweep = makeSweep(host, [rung('no timer', BASE)]);
    sweep.start();
    runToCompletion(sweep);

    // Pinned on the opening clause, which is the part that carries the meaning: the
    // sweep refuses to attribute anything when no rung produced a timing. The
    // previous assertion looked for the words "not a measurement", which is not
    // in the sentence at all — it was a phrasing change I made and never carried
    // into the test, which is exactly the kind of coupling that makes a test
    // expensive for no reason.
    const summary = sweep.summarise();
    expect(summary).toContain('No rung produced a GPU timing');
    expect(summary).not.toContain('Knee at');
  });

  it('summarise reports deltas against the cheapest rung, not absolutes', () => {
    const { host } = makeHost((index) => (index < 300 ? 4 : 19));
    const sweep = makeSweep(host, [rung('cheap', BASE), rung('expensive', BASE)]);
    sweep.start();
    runToCompletion(sweep);

    const summary = sweep.summarise();
    expect(summary).toContain('Cheapest rung: "cheap"');
    expect(summary).toContain('"expensive"');
  });
});

describe('PIPELINE_RUNGS', () => {
  it('starts from everything off, so the later rungs are marginal costs', () => {
    const floor = PIPELINE_RUNGS[0];
    expect(floor.label).toContain('everything off');
    const config = floor.config;
    expect(config.enableResolutionScaling).toBe(false);
    expect(config.enableColorQuantization).toBe(false);
    expect(config.enableDithering).toBe(false);
    expect(config.enableDepthFog).toBe(false);
    expect(config.enableFilmGrain).toBe(false);
    expect(config.enableVignette).toBe(false);
  });

  it('has no byte budget, because a preset cannot allocate geometry', () => {
    for (const pipelineRung of PIPELINE_RUNGS) {
      expect(pipelineRung.maxBytes ?? 0).toBe(0);
    }
  });

  it('marks the shipped rungs so the summary can report headroom', () => {
    const shipped = PIPELINE_RUNGS.filter((entry) => entry.shipped === true);
    expect(shipped.length).toBeGreaterThan(0);
  });

  it('keeps exactly one empty config, which is the live-config snapshot marker', () => {
    // The camera system substitutes the live pipeline config for rungs whose
    // config is empty. More than one empty rung would mean more than one place
    // quietly measuring whatever the previous rung left behind.
    const empty = PIPELINE_RUNGS.filter((entry) => Object.keys(entry.config).length === 0);
    expect(empty).toHaveLength(1);
    expect(empty[0].shipped).toBe(true);
  });

  it('varies resolution scale, which is the only rung that moves the world pass', () => {
    const scales = PIPELINE_RUNGS
      .map((entry) => entry.config.internalResolutionScale)
      .filter((value): value is number => typeof value === 'number');
    expect(new Set(scales).size).toBeGreaterThan(1);
  });

  it('every preset is a partial, never a full config', () => {
    // A rung that restated every key would silently pin values the ladder meant
    // to inherit from whatever came before, and the attribution would be wrong.
    const partials: PipelinePreset[] = PIPELINE_RUNGS.map((entry) => entry.config);
    for (const partial of partials) {
      const keys = Object.keys(partial);
      if (keys.length === 0) continue;
      expect(keys.length).toBeLessThan(8);
    }
  });
});