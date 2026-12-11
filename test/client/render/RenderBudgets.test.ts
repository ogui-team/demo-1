// @vitest-environment happy-dom

/**
 * The render budgets, and the dev build that FAILS on them.
 *
 * THE POINT OF THIS FILE
 * ----------------------
 * A budget that nothing enforces is a number in a file. So these tests are
 * about the ENFORCEMENT, not about the arithmetic:
 *
 *   - the check THROWS on an over-budget sample (a check that only warns
 *     is a check the player finds out about);
 *   - a dev build really does fail on it, through the pipeline's own render
 *     path — the throw is the failure, and the test asserts the throw;
 *   - a frame INSIDE the budget does not fail, because a gate that always
 *     fires is a gate people learn to ignore;
 *   - the dev gate is folded at BUILD time, so it is not silently disabled
 *     in the browser by a `typeof process` guard that is false there.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  EDITOR_RENDER_BUDGET_OVERRIDE,
  RENDER_PERFORMANCE_BUDGETS,
  RenderBudgetExceededError,
  assertRenderBudgetConfiguration,
  assertRenderBudgets,
  evaluateRenderBudgets,
  formatRenderBudgetViolations,
  getRenderBudgets,
  setRenderBudgetOverride,
  type RenderBudgetSample,
} from '@engine/1-kernel/core/PerformanceBudgets';
import { PS1RenderingPipeline } from '@engine/2-systems/render/PS1RenderingPipeline';

const INSIDE_BUDGET: RenderBudgetSample = {
  drawCalls: 10,
  triangles: 1_000,
  shadowCasters: 2,
  materials: 3,
};

describe('the render budget check', () => {
  it('finds nothing wrong with a sample inside every budget', () => {
    expect(evaluateRenderBudgets(INSIDE_BUDGET)).toEqual([]);
  });

  it('treats a sample exactly on the ceiling as inside it', () => {
    // A budget is a CEILING. A frame that costs exactly the budget is
    // inside it, and `>=` would make the budget unmeetable.
    const onTheCeiling: RenderBudgetSample = {
      drawCalls: RENDER_PERFORMANCE_BUDGETS.maxDrawCalls,
      triangles: RENDER_PERFORMANCE_BUDGETS.maxTriangles,
      shadowCasters: RENDER_PERFORMANCE_BUDGETS.maxShadowCasters,
      materials: RENDER_PERFORMANCE_BUDGETS.maxMaterials,
    };
    expect(evaluateRenderBudgets(onTheCeiling)).toEqual([]);
  });

  it('names every budget a sample breaks', () => {
    const violations = evaluateRenderBudgets({
      drawCalls: RENDER_PERFORMANCE_BUDGETS.maxDrawCalls + 1,
      triangles: RENDER_PERFORMANCE_BUDGETS.maxTriangles + 1,
      shadowCasters: RENDER_PERFORMANCE_BUDGETS.maxShadowCasters + 1,
      materials: RENDER_PERFORMANCE_BUDGETS.maxMaterials + 1,
    });
    expect(violations.map((violation) => violation.metric).sort()).toEqual([
      'drawCalls',
      'materials',
      'shadowCasters',
      'triangles',
    ]);
    for (const violation of violations) {
      expect(violation.value).toBeGreaterThan(violation.budget);
      expect(violation.message).toContain(violation.metric);
    }
  });

  it('THROWS on an over-budget sample, and carries the violations', () => {
    // The throw IS the failure. A check that only returned a list would be a
    // report, and a report nobody reads is a comment.
    let thrown: unknown = null;
    try {
      assertRenderBudgets({
        ...INSIDE_BUDGET,
        drawCalls: RENDER_PERFORMANCE_BUDGETS.maxDrawCalls + 1,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RenderBudgetExceededError);
    const error = thrown as RenderBudgetExceededError;
    expect(error.violations).toHaveLength(1);
    expect(error.violations[0].metric).toBe('drawCalls');
    expect(error.message).toContain('drawCalls');
  });

  it('does not throw on a sample inside every budget', () => {
    expect(() => assertRenderBudgets(INSIDE_BUDGET)).not.toThrow();
  });

  it('formats the violations into one line', () => {
    const violations = evaluateRenderBudgets({
      ...INSIDE_BUDGET,
      triangles: RENDER_PERFORMANCE_BUDGETS.maxTriangles + 1,
    });
    const line = formatRenderBudgetViolations(violations);
    expect(line).toContain('triangles');
    expect(line.split('\n')).toHaveLength(1);
    expect(formatRenderBudgetViolations([])).toBe('no render budget violations');
  });

  it('refuses a budget table that cannot be enforced', () => {
    // A budget of zero, or a scale range that runs backwards, is a table
    // that either never fires or fires on everything.
    expect(() => assertRenderBudgetConfiguration()).not.toThrow();
    expect(() => assertRenderBudgetConfiguration({
      maxDrawCalls: 0,
      maxTriangles: 1,
      maxShadowCasters: 1,
      maxMaterials: 1,
      targetFrameMs: 16.67,
      minInternalResolutionScale: 0.25,
      maxInternalResolutionScale: 1,
    })).toThrow(/maxDrawCalls/);
    expect(() => assertRenderBudgetConfiguration({
      maxDrawCalls: 1,
      maxTriangles: 1,
      maxShadowCasters: 1,
      maxMaterials: 1,
      targetFrameMs: 16.67,
      minInternalResolutionScale: 0.9,
      maxInternalResolutionScale: 0.25,
    })).toThrow(/run backwards/);
  });
});

describe('a dev build fails on a render budget', () => {
  let clock = 0;
  let pipeline: PS1RenderingPipeline | null = null;

  function makePipeline(callsPerRender: number): PS1RenderingPipeline {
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
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 2, 5);
    camera.updateMatrixWorld(true);
    scene.add(camera);
    const created = new PS1RenderingPipeline(
      renderer as unknown as THREE.WebGLRenderer,
      scene,
      camera,
      { internalResolutionScale: 0.6 },
    );
    pipeline = created;
    return created;
  }

  beforeEach(() => {
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });

  afterEach(() => {
    pipeline?.destroy();
    pipeline = null;
    vi.restoreAllMocks();
  });

  it('throws out of the render path when the frame costs more than the budget', () => {
    // Two render calls a frame (the world and the composite), each far over
    // the draw-call budget on its own.
    const overBudget = makePipeline(2_000);
    clock += 16;
    expect(() => overBudget.render()).toThrow(RenderBudgetExceededError);

    // And the failure is READABLE afterwards, not just thrown: a diagnostic
    // that cannot see the numbers cannot report them.
    const failure = overBudget.getLastRenderBudgetFailure();
    expect(failure).not.toBeNull();
    expect(failure?.violations.map((violation) => violation.metric)).toContain('drawCalls');
    expect(overBudget.getLastRenderBudgetSample()?.drawCalls)
      .toBeGreaterThan(RENDER_PERFORMANCE_BUDGETS.maxDrawCalls);
  });

  it('does not throw when the frame is inside every budget', () => {
    const inside = makePipeline(1);
    clock += 16;
    expect(() => inside.render()).not.toThrow();
    expect(inside.getLastRenderBudgetFailure()).toBeNull();
  });

  it('says the failure once per broken budget set, and keeps the numbers current', () => {
    const overBudget = makePipeline(2_000);
    clock += 16;
    expect(() => overBudget.render()).toThrow(RenderBudgetExceededError);
    // The same set of broken budgets again: the failure is not re-raised, so
    // a permanently over-budget scene says so once rather than sixty times a
    // second — but the CURRENT numbers are still there.
    clock += 16;
    expect(() => overBudget.render()).not.toThrow();
    expect(overBudget.getLastRenderBudgetFailure()).not.toBeNull();
    expect(overBudget.getLastRenderBudgetSample()?.drawCalls)
      .toBeGreaterThan(RENDER_PERFORMANCE_BUDGETS.maxDrawCalls);
  });

  it('enforces the editor override ceiling instead of the default shadow-caster budget', () => {
    // The editor installs EDITOR_RENDER_BUDGET_OVERRIDE (maxShadowCasters 10_000)
    // on entry. With it installed, a frame whose shadow casters exceed the
    // gameplay ceiling (400) but stay under the editor ceiling must not fail.
    setRenderBudgetOverride(EDITOR_RENDER_BUDGET_OVERRIDE);
    const pipeline = makeShadowCasterPipeline(500);
    try {
      clock += 16;
      expect(() => pipeline.render()).not.toThrow(RenderBudgetExceededError);
      expect(pipeline.getLastRenderBudgetFailure()).toBeNull();
      // Restore the gameplay ceiling: the same frame now fails.
      setRenderBudgetOverride(null);
      clock += 16;
      expect(() => pipeline.render()).toThrow(RenderBudgetExceededError);
      expect(pipeline.getLastRenderBudgetFailure()?.violations.map((v) => v.metric)).toContain(
        'shadowCasters',
      );
    } finally {
      setRenderBudgetOverride(null);
      pipeline.destroy();
    }
  });

  it('expires a time-boxed override and falls back to the steady budgets', () => {
    // The frontier spawn sequence installs a time-boxed override because its
    // transient (build overview, pack sync, fanfare) outlives every coroutine
    // that could clear it. Inside the window the raised ceiling holds; after
    // the deadline the steady budgets gate again — with no explicit clear.
    setRenderBudgetOverride(
      { ...RENDER_PERFORMANCE_BUDGETS, maxTriangles: 2_000_000 },
      { expiresAfterMs: 1_000 },
    );
    try {
      expect(getRenderBudgets().maxTriangles).toBe(2_000_000);
      clock += 999;
      expect(getRenderBudgets().maxTriangles).toBe(2_000_000);
      clock += 1;
      expect(getRenderBudgets().maxTriangles).toBe(RENDER_PERFORMANCE_BUDGETS.maxTriangles);
    } finally {
      setRenderBudgetOverride(null);
    }
  });

  function makeShadowCasterPipeline(shadowCasters: number): PS1RenderingPipeline {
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
      getRenderTarget: () => null,
      setRenderTarget: () => undefined,
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(1920, 1080),
      clear: () => undefined,
      clearDepth: () => undefined,
      render: () => {
        info.render.calls += 1;
        info.render.triangles += 2;
      },
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    for (let i = 0; i < shadowCasters; i += 1) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
      m.castShadow = true;
      scene.add(m);
    }
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 2, 5);
    camera.updateMatrixWorld(true);
    scene.add(camera);
    return new PS1RenderingPipeline(renderer, scene, camera, { internalResolutionScale: 0.6 });
  }
});

describe('the dev gate is folded at build time', () => {
  it('uses the bare NODE_ENV comparison, so it is not disabled in the browser', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../client/src/1-kernel/core/PerformanceBudgets.ts'),
      'utf8',
    );
    const declaration = source.match(/const IS_DEV_BUILD[\s\S]{0,200};/);
    // The scan must have MATCHED something. A region extraction that quietly
    // matched nothing would pass this test on any input whatsoever.
    expect(declaration).not.toBeNull();
    const region = declaration?.[0] ?? '';
    expect(region.length).toBeGreaterThan(0);
    expect(region).toContain("process.env.NODE_ENV !== 'production'");
    // `typeof process !== 'undefined' &&` is a RUNTIME check in the browser,
    // where `process` does not exist: the gate would be false in the only
    // place it matters. `bootstrapClientRuntime.ts` documents the trap.
    expect(region).not.toContain('typeof process');
  });
});
