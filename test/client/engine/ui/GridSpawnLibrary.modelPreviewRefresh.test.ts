// @vitest-environment happy-dom
/**
 * A spawn-library card for a model prop must re-render once its `.glb` lands.
 *
 * WHY THIS EXISTS
 * ---------------
 * A thumbnail is rendered ONCE, when the card is created. For a `custom` body
 * that moment usually precedes the model: nothing is in `GltfModelCache` yet, so
 * `buildRenderDataPreview` returns null and the card draws its glyph. Nothing
 * re-rendered it afterwards, so every model prop stayed a glyph for the whole
 * session while the world drew the actual model — and the only code that ever
 * redrew a card was the hover loop, which is why it looked like hovering loaded
 * the asset.
 *
 * The card now subscribes to the SAME cache the world draws from and re-renders
 * itself when the load settles. The three cases below pin: the wait starts, the
 * card is redrawn exactly once when it lands, and a MISS (no asset key) starts no
 * wait at all — otherwise every primitive card would subscribe to nothing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

let loaded = false;
let loadResolve: (() => void) | null = null;
const loadGltfModel = vi.fn(() => new Promise<void>((resolve) => { loadResolve = resolve; }));

vi.mock('@engine/2-systems/gameplay/systems/assets/GltfModelCache', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadGltfModel,
    hasLoadedGltfModel: () => loaded,
    createBestAvailableInstance: () => (loaded ? new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)) : null),
    isAuthoredModelBody: () => loaded,
  };
});

const { GridSpawnLibrary } = await import('@engine/4-runtime/ui/docking/GridSpawnLibrary');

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
    const glyphSpy = vi.spyOn(library, 'renderThumbnail');
    const blitSpy = vi.spyOn(library, 'blitPreviewToCard').mockImplementation(() => {});

    library.renderPreview(canvas, MODEL_ENTRY);

    // Before the model arrives: the glyph, and a wait registered on the real cache.
    expect(glyphSpy).toHaveBeenCalledTimes(1);
    expect(blitSpy).toHaveBeenCalledTimes(0);
    expect(loadGltfModel).toHaveBeenCalledWith('iron_hook_barrier');

    loaded = true;
    loadResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    // The card is live and redrawn from the loaded body — not left a glyph.
    expect(blitSpy).toHaveBeenCalledTimes(1);
    expect(library.previewCache.get(MODEL_ENTRY.id)).toBeTypeOf('string');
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

    expect(loadGltfModel).toHaveBeenCalledTimes(1);
    expect(library.pendingPreviewRefreshes.size).toBe(1);
  });
});
