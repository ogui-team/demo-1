// @vitest-environment happy-dom
/**
 * A spawn-library card for a model prop must re-render once its `.glb` lands.
 *
 * WHY THIS EXISTS
 * ---------------
 * A thumbnail is rendered ONCE, when the card is drawn. For a `custom` body
 * nothing is in `GltfModelCache` yet, so `buildRenderDataPreview` returns the
 * red 404 placeholder while kicking the load off. The card draws that
 * placeholder AND subscribes to the same cache the world draws from, so when
 * the load settles the card is redrawn from the real model instead of
 * sitting on a 404 until someone hovers.
 *
 * The three cases below pin: the wait is registered on the real cache, the
 * card is blitted again once the model lands, and a card with nothing
 * waiting on a model (a primitive) subscribes to nothing.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

let loaded = false;
let loadResolve: (() => void) | null = null;
const loadGltfModel = vi.fn(() => new Promise<void>((resolve) => { loadResolve = resolve; }));

vi.mock('@engine/2-systems/gameplay/systems/assets/GltfModelCache', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const loadedBody = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  return {
    ...actual,
    loadGltfModel,
    // `pendingPreviewAssetKey` and `buildRenderDataPreview` read `resolveModel`
    // (and `getPreviewModel`), not `hasLoadedGltfModel` — commit 7da8f355 moved
    // the preview path onto the non-evicting cache. Mocking the old function
    // left the wait state stuck on after the load landed, so the re-render took
    // the WAIT branch again and never cached a frame.
    resolveModel: (key: string) =>
      loaded ? { state: 'loaded', object: loadedBody() } : (actual.resolveModel as (k: string) => unknown)(key),
    getPreviewModel: (key: string) =>
      loaded ? loadedBody() : (actual.getPreviewModel as (k: string) => unknown)(key),
    hasLoadedGltfModel: () => loaded,
    createBestAvailableInstance: () => (loaded ? loadedBody() : null),
    isAuthoredModelBody: () => loaded,
  };
});

let GridSpawnLibrary: any;
beforeAll(async () => {
  ({ GridSpawnLibrary } = await import('@engine/4-runtime/ui/docking/GridSpawnLibrary'));
});

function makeLibrary() {
  const onSpawn = vi.fn();
  const library: any = new GridSpawnLibrary({ entries: [], onSpawn } as any);
  // The shared WebGL preview renderer cannot exist in happy-dom, so stand one in.
  library.previewRenderer = {
    render: vi.fn(),
    setSize: vi.fn(),
    dispose: vi.fn(),
    domElement: document.createElement('canvas'),
  };
  library.previewRendererCanvas = document.createElement('canvas');
  library.staticPreviewScene = new THREE.Scene();
  library.staticPreviewCamera = new THREE.PerspectiveCamera();
  library.ensureSharedPreviewRenderer = () => true;
  return library;
}

function makeCard() {
  const canvas = document.createElement('canvas');
  canvas.width = 100;
  canvas.height = 100;
  document.body.appendChild(canvas);
  return canvas;
}

const MODEL_ENTRY: any = {
  id: 'prop:iron_hook_barrier',
  label: 'Iron Hook Barrier',
  category: 'PROPS',
  glyph: '⚓',
  previewRenderData: { meshType: 'custom', color: 0xffffff, geometry: { assetKey: 'iron_hook_barrier' } },
};

const PRIMITIVE_ENTRY: any = {
  id: 'primitive:box',
  label: 'Box',
  category: 'GEOMETRY',
  glyph: '□',
  previewRenderData: { meshType: 'box', color: 0xffffff, geometry: { width: 1, height: 1, depth: 1 } },
};

beforeEach(() => {
  loaded = false;
  loadResolve = null;
  loadGltfModel.mockClear();
  document.body.innerHTML = '';
});

describe('spawn library preview refresh', () => {
  it('re-renders a model card once the model it was waiting on lands', async () => {
    const library = makeLibrary();
    const canvas = makeCard();
    const blitSpy = vi.spyOn(library, 'blitPreviewToCard').mockImplementation(() => {});

    library.renderPreview(canvas, MODEL_ENTRY);

    // Before the model arrives: the 404 placeholder frame is drawn and the
    // wait is registered on the real cache.
    expect(loadGltfModel).toHaveBeenCalledWith('iron_hook_barrier');
    expect(library.pendingPreviewRefreshes.size).toBe(1);
    expect(blitSpy).toHaveBeenCalledTimes(1);

    loaded = true;
    loadResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    // The card is live and redrawn from the loaded body — the 404 is gone.
    expect(blitSpy).toHaveBeenCalledTimes(2);
    expect(library.previewCache.get(MODEL_ENTRY.id)).toBeTypeOf('string');
  });

  it('swaps the hovered preview object when the model it waits on lands', async () => {
    const library = makeLibrary();
    const canvas = makeCard();

    library.startHoverAnimation(canvas, MODEL_ENTRY);
    const before = library.hoverPreviewScenes.get(canvas);
    expect(before).toBeTruthy();
    const oldObject = before?.object;
    // Waiting: the hover scene shows the 404 placeholder, a subscription is up.
    expect(library.hoverPreviewRefreshes.size).toBe(1);

    loaded = true;
    loadResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    // Landed: the hover scene was swapped to the real body, under the pointer.
    const after = library.hoverPreviewScenes.get(canvas);
    expect(library.hoverPreviewRefreshes.size).toBe(0);
    expect(after).toBeTruthy();
    expect(after?.object).not.toBe(oldObject);
  });

  it('subscribes to nothing for a preview that is not waiting on a model', () => {
    const library = makeLibrary();
    const canvas = makeCard();

    library.renderPreview(canvas, PRIMITIVE_ENTRY);

    // A primitive is built synchronously; there is no load to wait for.
    expect(loadGltfModel).not.toHaveBeenCalled();
    expect(library.pendingPreviewRefreshes.size).toBe(0);
  });

  it('does not subscribe twice for the same card', () => {
    const library = makeLibrary();
    const canvas = makeCard();

    library.renderPreview(canvas, MODEL_ENTRY);
    library.renderPreview(canvas, MODEL_ENTRY);

    // One subscription per entry id, whatever the render count is.
    expect(library.pendingPreviewRefreshes.size).toBe(1);
  });
});
