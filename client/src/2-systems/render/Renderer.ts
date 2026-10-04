import * as THREE from 'three';
import { getCamera, getProjectionPolicyConfig } from './Camera';
import { beginGpuFrame, disposeGpuTimer, endGpuFrame, initGpuTimer } from './GpuTimer';
import type { RenderOriginShift } from './world/RenderOriginShift';
import { renderViewModelLayer } from './ViewModelLayer';

/**
 * Renderer module
 * Handles WebGL renderer initialization and rendering
 */

let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.Camera | null = null;
/** Floating-origin shifter for {@link render}. Null = origin-rebase disabled. */
let renderOrigin: RenderOriginShift | null = null;

export function initRenderer(
  canvasElement: HTMLCanvasElement,
  sceneRef: THREE.Scene,
  cameraRef: THREE.Camera,
  containerElement?: HTMLElement
): THREE.WebGLRenderer {
  scene = sceneRef;
  camera = cameraRef;

  // Phase 0 / B3: log depth is a WebGLRenderer CONSTRUCTION flag, so it has to
  // be read here — it cannot be toggled after construction. The policy resolves
  // to `false` by default, so this is a no-op unless the logarithmic large-world
  // path was explicitly requested via `setProjectionPolicy`.
  const projection = getProjectionPolicyConfig();

  renderer = new THREE.WebGLRenderer({
    canvas: canvasElement,
    antialias: false, // PS1 aesthetic
    powerPreference: 'high-performance',
    logarithmicDepthBuffer: projection.logarithmicDepthBuffer,
  });
  canvasElement.dataset.engineCanvas = 'true';

  // Bind the GPU timer here rather than lazily on first read, so the very first
  // frame already has an instrument on it. A diagnostic that only exists after
  // you go looking for it is one you never get to compare against a baseline.
  initGpuTimer(renderer);

  // PS1-style output gains nothing from high-DPI backbuffers, and the extra fill cost
  // dominates empty-scene frame time in production sampling.
  renderer.setPixelRatio(1);
  
  // If a container is provided (editor layout), size to fit it; otherwise fullscreen
  if (containerElement) {
    const rect = containerElement.getBoundingClientRect();
    setSafeRendererSize(renderer, rect.width, rect.height);
  } else {
    setSafeRendererSize(renderer, window.innerWidth, window.innerHeight);
  }
  
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  return renderer;
}

export function render(): void {
  if (!renderer || !scene) return;
  const activeCamera = getCamera() ?? camera;
  if (!activeCamera) return;
  // Origin-rebase window, paired exactly like the one in
  // PS1RenderingPipeline.render(). Both entry points are wrapped because which
  // one the frame uses is resolved at runtime, and a shift installed in only
  // one of them yields a world that is rebased in the editor and unshifted in
  // play — a bug that survives a smoke test and fails hours later.
  //
  // The viewmodel pass runs INSIDE the window: it reads the same camera, so a
  // rebased world with an unshifted weapon in front of it is exactly the
  // mismatch this placement prevents.
  if (renderOrigin !== null) renderOrigin.beginRenderFrame(activeCamera);
  // GPU-timer bracket. OUTSIDE the origin window on purpose: the timer measures
  // GPU time for everything inside, and the origin shift is two float
  // subtractions — including it would only add noise. Inside `try` so a throw
  // from the render below still closes the window and does not leave a query
  // open, which would wedge the instrument for the rest of the session.
  beginGpuFrame();
  try {
    renderer.render(scene, activeCamera);
    // The first-person layer is a SECOND pass, not a `renderOrder` trick. It has
    // to run after this one so its depth buffer starts empty: that is what lets a
    // held weapon occlude itself correctly while the world, whose depth was just
    // cleared, still cannot swallow it. See ViewModelLayer.ts for why none of the
    // single-pass alternatives work.
    renderViewModelLayer(renderer, activeCamera);
  } finally {
    endGpuFrame();
    if (renderOrigin !== null) renderOrigin.endRenderFrame(activeCamera);
  }
}

export function setRendererSize(width: number, height: number): void {
  if (!renderer) return;
  setSafeRendererSize(renderer, width, height);
}

export function getRenderer(): THREE.WebGLRenderer | null {
  return renderer;
}

/**
 * Binds the floating-origin shifter used by {@link render}.
 *
 * Null by default, which makes {@link render} byte-identical to its previous
 * behaviour until the rebase is deliberately switched on. Set by the bootstrap
 * layer, and released again in {@link disposeRenderer} so a torn-down level
 * cannot keep a reference to a shifter that owns a disposed world.
 */
export function setRenderOrigin(origin: RenderOriginShift | null): void {
  renderOrigin = origin;
}

/**
 * Phase 0 / B4 leak fix: drop every module-level reference and free the GL
 * context. `initRenderer()` previously had no counterpart, so a level teardown
 * left the previous level's renderer, scene and camera reachable — and its
 * WebGL context alive — for the entire lifetime of the page.
 *
 * Idempotent: a second call is a no-op because `renderer` is null.
 */
export function disposeRenderer(): void {
  if (renderer) {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  // Drop the timer's query BEFORE the context is forced to die. A `WebGLQuery`
  // belongs to the context that made it; asking a dead context to delete it
  // throws on every GL call, so the order here is the whole reason this line is
  // not simply part of the block above.
  disposeGpuTimer();
  renderer = null;
  scene = null;
  camera = null;
  renderOrigin = null;
}

function setSafeRendererSize(target: THREE.WebGLRenderer, width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return;
  }
  target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
}
