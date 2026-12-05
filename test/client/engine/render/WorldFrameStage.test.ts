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

/**
 * The shared world-frame stage — order, target, and the pass that used to be
 * missing.
 *
 * THE BUG CLASS
 * -------------
 * "Render the world for a frame" existed three times, hand-written per render
 * entry point, and the third copy — the CrunchyModern branch in
 * `EngineBootstrapCore` — rendered `scene` and nothing else: no 2D layer
 * passes at all. Switching looks silently dropped every background parallax
 * layer, every tilemap, every sprite, the 2D foliage and the UI2D health bars.
 * The ordering that makes the first-person layer land correctly ("immediately
 * after the 3D world, immediately before the 2D passes") was a comment in one
 * of the three files.
 *
 * WHAT THIS PINS
 * --------------
 * The stage's call ORDER (a swap is the classic regression: overlays painting
 * over the weapon, or the weapon clearing the overlays' depth), the TARGET it
 * renders into, the `autoClear` contract the external passes depend on (clear
 * depth only, composite over), and — the half of the bug that was invisible —
 * that the viewmodel pass receives the SAME shift instance the caller's window
 * used. The call-site cases at the bottom pin that both live entry points go
 * through this module, because a fourth hand-written copy is how the next one
 * goes missing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  collectExternalRenderPasses,
  renderWorldFrameInto,
} from '@engine/2-systems/render/world/WorldFrameStage';
import type { TwoDRenderPass } from '@engine/2-systems/render/2d/TwoDTypes';
import { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';
import { getContext, setContext } from '@engine/1-kernel/core/public-api';
import { addToViewModelLayer, viewModelScene } from '@engine/2-systems/render/ViewModelLayer';

const ROOT = resolve(__dirname, '../../../../');
const PS1_PIPELINE = resolve(ROOT, 'client/src/2-systems/render/PS1RenderingPipeline.ts');
const BOOTSTRAP = resolve(ROOT, 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts');

/** One recorded renderer action: kind, the target, and what was drawn. */
interface Call {
  kind: 'setRenderTarget' | 'clear' | 'clearDepth' | 'render';
  target?: THREE.WebGLRenderTarget | null;
  scene?: THREE.Object3D;
  /** The camera's pose COPIED at draw time — the live camera is restored after the window. */
  cameraPosition?: THREE.Vector3;
  autoClear?: boolean;
}

function fakeRenderer() {
  const calls: Call[] = [];
  const renderer = {
    autoClear: true,
    setRenderTarget: vi.fn((target: THREE.WebGLRenderTarget | null) => {
      calls.push({ kind: 'setRenderTarget', target });
    }),
    clear: vi.fn(() => {
      calls.push({ kind: 'clear', autoClear: renderer.autoClear });
    }),
    clearDepth: vi.fn(() => {
      calls.push({ kind: 'clearDepth', autoClear: renderer.autoClear });
    }),
    render: vi.fn((scene: THREE.Object3D, camera?: THREE.Camera) => {
      calls.push({
        kind: 'render',
        scene,
        cameraPosition: camera ? camera.position.clone() : undefined,
        autoClear: renderer.autoClear,
      });
    }),
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, calls };
}

function pass(layer: TwoDRenderPass['layer']): TwoDRenderPass {
  return { layer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() };
}

function emptyLayer(): void {
  for (const child of [...viewModelScene.children]) {
      if (!(child as unknown as { isLight?: boolean }).isLight) viewModelScene.remove(child);
  }
}

describe('the world-frame stage (WorldFrameStage)', () => {
  afterEach(() => {
    emptyLayer();
    vi.restoreAllMocks();
  });

  it('draws background layers, the world, the first-person layer, then the overlays — in that order', () => {
    // THE ordering contract, asserted as an index sequence rather than as
    // "called somewhere": a swap of any two neighbours is the regression.
    const background = pass('background');
    const world2D = pass('world2D');
    const ui2D = pass('ui2D');
    const externalPasses = [world2D, background, ui2D];

    // A visible weapon root, so the first-person pass actually draws — an
    // empty layer returns early and the order test would pass vacuously.
    const scene = new THREE.Scene();
    const weapon = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.6));
    mesh.visible = true;
    weapon.add(mesh);
    addToViewModelLayer(weapon);

    setContext('game');
    const { renderer, calls } = fakeRenderer();
    const target = new THREE.WebGLRenderTarget(320, 200);
    renderWorldFrameInto({
      renderer,
      scene,
      activeCamera: new THREE.PerspectiveCamera(),
      renderOrigin: null,
      target,
      externalPasses,
    });

    const drawKinds = calls.filter((call) => call.kind === 'render').map((call) => call.scene);
    const worldIndex = calls.findIndex((call) => call.kind === 'render' && call.scene === scene);
    const backgroundIndex = calls.findIndex((call) => call.kind === 'render' && call.scene === background.scene);
    const world2DIndex = calls.findIndex((call) => call.kind === 'render' && call.scene === world2D.scene);
    const ui2DIndex = calls.findIndex((call) => call.kind === 'render' && call.scene === ui2D.scene);
    const viewmodelIndex = calls.findIndex((call) => call.kind === 'render' && call.scene === viewModelScene);

    expect(drawKinds).toHaveLength(5);
    expect(backgroundIndex).toBeGreaterThanOrEqual(0);
    expect(backgroundIndex).toBeLessThan(worldIndex);
    expect(worldIndex).toBeLessThan(viewmodelIndex);
    // The weapon is after the world (its depth buffer starts empty) and before
    // the overlays (they composite over the frame). Both neighbours constrain it.
    expect(viewmodelIndex).toBeLessThan(world2DIndex);
    expect(world2DIndex).toBeLessThan(ui2DIndex);

    // The target is bound once, up front, and the frame is cleared into it.
    expect(calls[0]).toMatchObject({ kind: 'setRenderTarget', target });
    expect(calls.some((call) => call.kind === 'clear')).toBe(true);
  });

  it('holds the autoClear contract the overlay passes depend on', () => {
    // The external passes force autoClear false so each composites over the
    // frame instead of wiping it, and restore the renderer's own value after.
    // A pass that ran with autoClear true would erase the world; one that left
    // it false would erase the next frame.
    const background = pass('background');
    const world2D = pass('world2D');
    const { renderer, calls } = fakeRenderer();
    const scene = new THREE.Scene();

    renderWorldFrameInto({
      renderer,
      scene,
      activeCamera: new THREE.PerspectiveCamera(),
      renderOrigin: null,
      target: null,
      externalPasses: [background, world2D],
    });

    const externalRenders = calls.filter(
      (call) => call.kind === 'render' && (call.scene === background.scene || call.scene === world2D.scene),
    );
    expect(externalRenders).toHaveLength(2);
    for (const call of externalRenders) {
      expect(call.autoClear).toBe(false);
    }
    expect(renderer.autoClear).toBe(true);

    // And each pass clears depth before it draws — the occlusion contract.
    const clearDepths = calls.filter((call) => call.kind === 'clearDepth');
    expect(clearDepths).toHaveLength(2);
  });

  it('hands the first-person pass the SAME shift instance the window used', () => {
    // The second half of the POS-001 family: the viewmodel roots are posed in
    // world space during the update phase, so the layer needs the exact origin
    // the caller's window read. Passing null here while the window shifted, or
    // a different instance, displaces the weapon by the whole origin.
    const scene = new THREE.Scene();
    const weapon = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.6));
    mesh.visible = true;
    weapon.add(mesh);
    addToViewModelLayer(weapon);

    const shift = new RenderOriginShift({ initialX: 1200, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    setContext('game');
    const { renderer, calls } = fakeRenderer();
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 5000);
    camera.position.set(1200, 0, 0);
    camera.updateMatrixWorld(true);

    shift.beginRenderFrame(camera);
    try {
      renderWorldFrameInto({
        renderer,
        scene,
        activeCamera: camera,
        renderOrigin: shift,
        target: null,
        externalPasses: [],
      });
    } finally {
      shift.endRenderFrame(camera);
    }

    // The viewmodel drew inside the window, with the camera already shifted:
    // the layer's own conversion is ViewModelLayer's business; what this stage
    // owes is that the instance reaches it. The camera pose AT DRAW TIME is the
    // observable — render space means (0,0,0) for a camera at (1200,0,0) —
    // and the weapon's drawn offset is asserted in
    // ViewModelLayer.originSpace.test.ts.
    const viewmodelCall = calls.find((call) => call.kind === 'render' && call.scene === viewModelScene);
    expect(viewmodelCall).toBeDefined();
    expect(viewmodelCall!.cameraPosition!.x).toBeCloseTo(0, 9);
    // And the world itself drew against that same render-space camera, so the
    // whole stage — world, weapon, overlays — is one space per frame.
    const worldCall = calls.find((call) => call.kind === 'render' && call.scene === scene);
    expect(worldCall!.cameraPosition!.x).toBeCloseTo(0, 9);
    shift.dispose();
  });

  it('collects nothing when no 2D system offers a pass, and skips the passes cleanly', () => {
    // A frame in a runtime with no 2D systems registered: the collect must not
    // throw and the stage must still draw the world.
    const passes = collectExternalRenderPasses();
    expect(Array.isArray(passes)).toBe(true);

    const { renderer, calls } = fakeRenderer();
    const scene = new THREE.Scene();
    renderWorldFrameInto({
      renderer,
      scene,
      activeCamera: new THREE.PerspectiveCamera(),
      renderOrigin: null,
      target: null,
      externalPasses: [],
    });
    expect(calls.filter((call) => call.kind === 'render' && call.scene === scene)).toHaveLength(1);
  });
});

describe('both live entry points render through the shared stage', () => {
  // THE CALL-SITE GUARD, same discipline as EntityRootOriginOffset's: the
  // wiring is not observable from a unit test (it needs a GL context), so the
  // scan asserts its regions are FOUND before asserting their content — a
  // rename fails loudly instead of the guard quietly matching nothing.

  it('renders every PS1 pipeline target mode through the stage', () => {
    const text = readFileSync(PS1_PIPELINE, 'utf8');
    // The four target modes (bypass, scaled, full-res, direct) all collapsed
    // into stage calls; a future fifth mode that hand-writes the sequence is
    // what this counts.
    const calls = text.match(/renderWorldFrameInto\(\{/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(text).toContain('collectExternalRenderPasses()');
  });

  it('renders through the render closure through the stage, with the external passes', () => {
    // The actual bug: the render closure used to call renderingPipeline.render()
    // directly, which internally routes through renderWorldFrameInto — so the
    // shared stage, the external 2D passes, and the origin window all apply.
    const text = readFileSync(BOOTSTRAP, 'utf8');
    const closureStart = text.indexOf('const renderUnsub = onRender(() => {');
    expect(closureStart, 'the render closure moved — this guard is no longer testing anything').toBeGreaterThan(-1);
    const closureEnd = text.indexOf('cleanupCallbacks.push(renderUnsub);', closureStart);
    expect(closureEnd, 'the render closure end moved — this guard is no longer testing anything').toBeGreaterThan(closureStart);
    const closure = text.slice(closureStart, closureEnd);

    expect(closure).toContain('renderingPipeline.render()');
    // The stage is reached through the pipeline's internal renderWorldFrameInto
    // calls (see PS1RenderingPipeline.renderFrame), so the 2D passes compose.
    // And the stage still runs inside the origin window (offset applied in the
    // closure, restored after the pipeline renders).
    expect(closure).toContain('offsetEntityRootForRenderWindow(scene, origin)');
    expect(closure).toContain('restoreEntityRootAfterRenderWindow(displaced)');
  });
});
