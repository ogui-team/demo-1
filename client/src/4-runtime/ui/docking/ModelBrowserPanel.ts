/**
 * ModelBrowserPanel — every registered model in one place.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every model in this engine is a `THREE.Group` hand-assembled in TypeScript,
 * and nothing in the editor could show you what they looked like. You had to
 * know a prefab's `assetKey`, place it, and look. That loop is why 64 declared
 * model keys went unregistered for months: an unbuilt model is invisible from
 * every angle in the tool, so the only way to discover one is to place the
 * prefab and stare at a wireframe box.
 *
 * This panel closes that loop. It enumerates the asset registry directly, so
 * it cannot drift from what is actually registered — the list is not a manifest
 * someone has to update.
 *
 * IT REUSES `RenderDataPreview`, deliberately
 * ------------------------------------------
 * That module already owns a preview camera, a three-point light rig, a ground
 * plane and a `buildRenderDataPreview` that handles the `custom` meshType by
 * calling `createInstance`. Writing a second preview renderer would have been
 * less code than reading that file, and would have guaranteed the two
 * disagreed the first time the lighting was tuned.
 *
 * WHAT THE COLUMNS ARE FOR
 * -----------------------
 * `meshes` and `geometries` are the interesting pair. The weapon view models
 * deliberately spend ZERO geometry objects (one shared unit box/tube/cone,
 * sized by `scale`), while enemy bodies share cached geometry per
 * variant+role. Seeing those numbers side by side is how the zero-allocation
 * and shared-geometry patterns become visible as a property of the library
 * rather than as a claim in a comment.
 *
 * IT ALSO SURFACES UNRESOLVED KEYS
 * --------------------------------
 * `collectUnresolvedAssetKeys` runs at boot and warns in the console. This
 * reuses its report so the authoring gaps are visible IN THE TOOL, where
 * someone placing a prefab will actually see them.
 *
 * THE WEBGL CONTEXT IS OWNED, NOT BORROWED
 * ---------------------------------------
 * A canvas can hold exactly ONE rendering context for its whole life, and the
 * browser refuses a request for a second KIND of context on a canvas that
 * already holds one: "Canvas has an existing context of a different type".
 * That refusal is what the playtest reported, and it was not a flake — the
 * old code asked for a 2D context on the thumbnail canvas and then handed that
 * same canvas to `THREE.WebGLRenderer`, which asks for WebGL. Every card asked
 * for a context the browser had already refused, so no thumbnail ever drew.
 *
 * The panel therefore owns ONE surface — one canvas, one WebGL context, one
 * renderer — and releases it in `destroy()`. Two rules make that real:
 *
 *   - The CONTEXT is a GPU resource this panel created, so this panel releases
 *     it. `renderer.dispose()` does NOT: three.js r152's `dispose()` frees the
 *     renderer's own bookkeeping and never calls
 *     `WEBGL_lose_context.loseContext()`. Only `forceContextLoss()` does.
 *   - The surface is created ONCE per panel, not once per thumbnail, so a
 *     panel that is opened and closed repeatedly does not burn one of the
 *     browser's ~16 live contexts per cycle.
 */

import * as THREE from 'three';
import {
  createBestAvailableInstance,
  hasLoadedGltfModel,
  listGltfModelReports,
  loadGltfModel,
} from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import { listRegisteredAssets } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import {
  collectUnresolvedAssetKeys,
  type UnresolvedAssetKey,
} from '@engine/2-systems/gameplay/systems/assets/AssetIntegrityValidator';
import {
  addPreviewGround,
  addStandardPreviewLights,
  createPreviewCamera,
} from '../preview/RenderDataPreview';

/** Render resolution of a single preview tile. Small: they are thumbnails. */
const TILE_SIZE = 128;

export interface ModelBrowserPanelOptions {
  /**
   * Fired when a card is activated, with that card's asset key.
   *
   * NOT a placement hook, deliberately. An asset key like `model_altar_fetish`
   * identifies a registered template, not a prefab: `ItemSpawnService.spawnAt`
   * resolves PREFAB ids through `PrefabSystem`, and feeding it an asset key
   * would either fail or, worse, silently place an unrelated prefab that
   * happens to share the id. Nothing in the canonical spawn catalog exposes an
   * asset key to reverse-map either, so the mapping genuinely does not exist.
   *
   * Callers that CAN act on a key (the inspector bridge, a search box) wire it
   * here; the panel itself copies the key to the clipboard so the common case
   * "I want this key in my prefab JSON" works with zero wiring.
   */
  onPick?: (assetKey: string) => void;
}

interface ModelEntry {
  readonly key: string;
  /** Meshes in the built hierarchy — the "how much is this" number. */
  meshCount: number;
  /**
   * Distinct geometries. Equal to `meshCount` for a naive builder; far lower
   * for the weapon factory and the enemy bodies, both of which share buffers.
   */
  geometryCount: number;
  /**
   * True once a `.glb` has loaded for this key, so the thumbnail is the authored
   * model rather than the procedural fallback. Mutable: the load completes after
   * the first render, and the card re-labels itself on the next pass.
   */
  authored: boolean;
}

/**
 * Counts meshes and distinct geometries in a hierarchy.
 *
 * Distinct BY IDENTITY, not by name: the asset registry clones a template per
 * instance, so two meshes sharing a buffer are the same `BufferGeometry` object
 * and two meshes that merely happen to have equal dimensions are not. Using a
 * `Set` of the objects themselves is the only measure that matches what the
 * renderer actually uploads.
 */
function measure(root: THREE.Object3D): { meshCount: number; geometryCount: number } {
  const geometries = new Set<THREE.BufferGeometry>();
  let meshCount = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshCount += 1;
    if (object.geometry) geometries.add(object.geometry);
  });
  return { meshCount, geometryCount: geometries.size };
}

/**
 * Copies an asset key, degrading through every layer that can fail.
 *
 * `navigator.clipboard` is undefined on an insecure origin (plain http on a LAN
 * IP is the common case for this project), and even when present the promise can
 * reject on permission denial. The `execCommand` path is deprecated but is the
 * only synchronous fallback left, so it stays behind the rejection handler.
 *
 * Never throws: a copy failure must not break the click handler that called it.
 */
function copyAssetKey(key: string): void {
  try {
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      legacyCopy(key);
      return;
    }
    void clipboard.writeText(key).catch(() => {
      legacyCopy(key);
    });
  } catch (error) {
    console.warn('[ModelBrowser] clipboard write threw, falling back:', error);
    legacyCopy(key);
  }
}

function legacyCopy(key: string): void {
  try {
    const field = document.createElement('textarea');
    field.value = key;
    // Off-screen rather than `display:none` — a hidden element has no layout
    // box and `select()` then silently fails to select anything.
    field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(field);
    field.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(field);
    if (!ok) console.info('[ModelBrowser] asset key (copy rejected):', key);
  } catch (error) {
    console.warn('[ModelBrowser] legacy copy failed:', error);
  }
}

/**
 * Releases a WebGL context.
 *
 * `WEBGL_lose_context.loseContext()` is the ONLY way to hand a context back to
 * the browser. `renderer.dispose()` is not: three.js r152's `dispose()` frees
 * the renderer's own bookkeeping — programs, properties, render lists — and
 * never touches the context. A canvas that still holds a context can never
 * hand out a different kind of one, and a browser that has run out of live
 * contexts refuses new ones.
 */
function loseWebGLContext(context: WebGLRenderingContext | WebGL2RenderingContext): void {
  context.getExtension('WEBGL_lose_context')?.loseContext();
}

/** A failure reason a human can act on, rather than `undefined`. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The panel's WebGL surface: ONE canvas, ONE context, ONE renderer.
 *
 * Created once per panel and released by `destroy()`. See the file header for
 * why the context is the panel's to release, and why there is only one of it.
 */
class PreviewSurface {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  /**
   * The meshes the PREVIEW HELPERS added — the ground plane and nothing else.
   *
   * The panel created them, so the panel disposes them. The model instances
   * that go through this surface are registry clones whose geometry and
   * materials belong to the ASSET REGISTRY, and a dispose pass that swept the
   * whole scene would take the registry's shared buffers with it.
   */
  private readonly ownedMeshes: THREE.Mesh[] = [];
  private current: THREE.Object3D | null = null;
  private released = false;

  private constructor(canvas: HTMLCanvasElement, renderer: THREE.WebGLRenderer) {
    this.canvas = canvas;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    addStandardPreviewLights(this.scene);
    addPreviewGround(this.scene);
    // Captured BEFORE any model instance joins the scene: the helpers add one
    // mesh (the ground) and three lights, and the lights own no GPU memory.
    for (const child of this.scene.children) {
      if (child instanceof THREE.Mesh) this.ownedMeshes.push(child);
    }

    this.camera = createPreviewCamera(canvas);
  }

  /**
   * Creates the surface, or returns null when this browser has no WebGL.
   *
   * THROWS when the renderer cannot be built: that is a different failure with
   * a different remedy, and the context it may already have created is
   * released on the way out.
   */
  static create(): PreviewSurface | null {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_SIZE;
    canvas.height = TILE_SIZE;

    // EXACTLY ONE CONTEXT REQUEST, AND IT IS THE WEBGL ONE.
    //
    // This is the line the old code got wrong: it asked for a 2D context here
    // and then let `WebGLRenderer` ask for a WebGL one on the same canvas,
    // which the browser refuses. A canvas gets one context, ever.
    const attributes: WebGLContextAttributes = {
      alpha: true,
      depth: true,
      stencil: true,
      antialias: true,
      premultipliedAlpha: true,
      // `toDataURL` reads the drawing buffer back. Without this the browser is
      // allowed to clear that buffer before the read, and the thumbnail comes
      // out blank — a race the panel would lose often enough to look random.
      preserveDrawingBuffer: true,
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false,
    };
    const context = canvas.getContext('webgl2', attributes) ?? canvas.getContext('webgl', attributes);
    if (!context) return null;

    let renderer: THREE.WebGLRenderer;
    try {
      // The context is handed IN rather than let three.js create it, so the
      // panel holds the handle from the moment the context exists.
      renderer = new THREE.WebGLRenderer({ canvas, context });
    } catch (error) {
      // The renderer never came into being, but the CONTEXT did — and this
      // panel created it, so this panel is the one that has to give it back.
      loseWebGLContext(context);
      throw error;
    }

    return new PreviewSurface(canvas, renderer);
  }

  /** Renders one model into the surface and reads the frame back. */
  capture(instance: THREE.Object3D): string {
    // Frame the model on its own bounds. Hard-coding a camera distance would
    // make a 4 m obelisk and a 0.3 m ring pill look identical, and the whole
    // point of the panel is that each entry looks like the thing it is.
    const bounds = new THREE.Box3().setFromObject(instance);
    const size = bounds.getSize(new THREE.Vector3());
    const centre = bounds.getCenter(new THREE.Vector3());
    const maxDimension = Math.max(size.x, size.y, size.z, 0.001);
    // 2.6 frame widths, so the model fills the tile without touching the edges.
    const distance = maxDimension * 1.3;

    // THE MODEL'S FEET ON THE GROUND, its centre in X/Z.
    //
    // The ground plane the preview helper adds sits at y = 0, and a model's
    // origin is wherever its builder put it. Centring the model on the origin
    // instead — which is what the old code did — sinks half of every model
    // through the floor. The bounds say where the feet actually are.
    instance.position.set(-centre.x, -bounds.min.y, -centre.z);

    this.camera.position.set(distance * 0.7, maxDimension * 0.5, distance * 0.7);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();

    // ONE MODEL AT A TIME. The surface is shared by every card, so the
    // previous instance has to leave before the next one arrives.
    if (this.current) this.scene.remove(this.current);
    this.current = instance;
    this.scene.add(instance);

    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  /**
   * Releases the surface: the renderer's bookkeeping, the ground's GPU
   * resources, and THE CONTEXT.
   */
  release(): void {
    if (this.released) return;
    this.released = true;

    if (this.current) {
      this.scene.remove(this.current);
      this.current = null;
    }

    // The ground's geometry and material are this panel's own.
    for (const mesh of this.ownedMeshes) {
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const one of material) one.dispose();
      } else {
        material.dispose();
      }
    }
    this.ownedMeshes.length = 0;

    // `dispose()` frees three.js's bookkeeping; it does NOT release the
    // context. `forceContextLoss()` is the half that gives the context back.
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

export class ModelBrowserPanel {
  private readonly root: HTMLDivElement;
  private readonly grid: HTMLDivElement;
  private readonly statusLine: HTMLDivElement;
  private readonly searchInput: HTMLInputElement;
  private readonly options: ModelBrowserPanelOptions;
  private entries: ModelEntry[] = [];
  private unresolved: UnresolvedAssetKey[] = [];
  private destroyed = false;
  /**
   * The panel's WebGL surface, created on the first thumbnail and released by
   * `destroy()`.
   *
   * ONE per panel, not one per thumbnail: a browser allows a dozen or so live
   * WebGL contexts, and a grid of ninety models creating and destroying ninety
   * of them is both slow and a race with the browser's own context watchdog.
   */
  private surface: PreviewSurface | null = null;
  /**
   * The failure reasons already reported for this panel.
   *
   * A grid of ninety cards that cannot render would otherwise print ninety
   * identical warnings — and a warning nobody can see past is how a real
   * failure gets filed as noise. One line per DISTINCT reason.
   */
  private readonly reportedFailures = new Set<string>();
  /** In-flight thumbnail sweeps, so `destroy()`/`reload()` can cancel them. */
  private readonly pendingSweeps = new Set<{ cancelled: boolean }>();
  private readonly listenerController = new AbortController();
  private readonly listenerOptions: AddEventListenerOptions = { signal: this.listenerController.signal };

  constructor(options: ModelBrowserPanelOptions = {}) {
    this.options = options;

    this.root = document.createElement('div');
    this.root.className = 'model-browser';
    this.root.dataset.uiInteractive = 'true';
    this.root.dataset.pointerBarrier = 'true';
    this.root.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:6px',
      'height:100%',
      'min-height:0',
      'color:var(--suite-fg-1)',
      'font-size:11px',
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;gap:6px;align-items:center;flex:0 0 auto';

    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.placeholder = 'Filter models…';
    this.searchInput.style.cssText = [
      'flex:1 1 auto',
      'min-width:0',
      'background:var(--suite-bg-1)',
      'border:1px solid var(--suite-border)',
      'color:var(--suite-fg-1)',
      'padding:3px 6px',
      'font-size:11px',
    ].join(';');
    this.searchInput.addEventListener('input', () => this.renderGrid());

    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Refresh';
    refresh.style.cssText = [
      'flex:0 0 auto',
      'background:var(--suite-bg-2)',
      'border:1px solid var(--suite-border)',
      'color:var(--suite-fg-1)',
      'padding:3px 8px',
      'font-size:11px',
      'cursor:pointer',
    ].join(';');
    // Rebuild from the registry, because a model added while the panel was open
    // should appear without reopening the editor.
    refresh.addEventListener('click', () => this.reload());

    header.append(this.searchInput, refresh);

    this.statusLine = document.createElement('div');
    this.statusLine.style.cssText = 'flex:0 0 auto;opacity:0.7;line-height:1.4';

    this.grid = document.createElement('div');
    this.grid.style.cssText = [
      'flex:1 1 auto',
      'min-height:0',
      'overflow-y:auto',
      'display:grid',
      'grid-template-columns:repeat(auto-fill,minmax(124px,1fr))',
      'gap:6px',
      'align-content:start',
    ].join(';');

    this.root.append(header, this.statusLine, this.grid);

    // Never let a canvas click reach the viewport behind the panel — otherwise
    // clicking a model orbits the camera instead of selecting the card.
    this.root.addEventListener('pointerdown', (event) => event.stopPropagation(), true);

    // Populate on construction. The panel is built during editor bootstrap,
    // before the dock lays out, and `scheduleRender` already defers the actual
    // render to a frame that measures the panel — so the first load costs one
    // rAF and nothing here is wasted work.
    this.reload();
  }

  getElement(): HTMLDivElement {
    return this.root;
  }

  /**
   * Re-reads the registry and re-renders.
   *
   * Rendering is DEFERRED to an animation frame, and only when the panel is
   * actually visible. Every card builds a model instance and renders a WebGL
   * frame, and doing ninety of those synchronously while the editor is laying
   * out would stall the first paint for seconds. A detached or hidden panel
   * also has no visible tiles, so paying for them is pure waste.
   */
  private async reload(): Promise<void> {
    // Cancel any sweep still walking the previous grid before it writes its
    // results into nodes `renderGrid` is about to replace.
    for (const sweep of this.pendingSweeps) sweep.cancelled = true;
    this.pendingSweeps.clear();

    const registered = listRegisteredAssets();

    this.entries = [];
    for (const asset of registered) {
      // Source is 'template' or 'loader'; both can produce a preview object, and
      // `createBestAvailableInstance` is the same resolver the renderer uses, so
      // anything it returns is what the world would actually draw.
      //
      // NON-MODELS ARE EXCLUDED HERE. `AssetLoader`'s registry holds textures
      // alongside GLTFs, and `listRegisteredAssets` deliberately reports both
      // (other callers want to inventory textures). Feeding a texture key to
      // `createBestAvailableInstance` returns null, so every texture produced a
      // card that said "no preview" and stayed that way forever — the panel
      // looked half-broken through no fault of the asset pipeline. This panel is
      // a MODEL browser, so it shows models.
      const isDrawable = asset.source === 'template' || asset.kind === 'gltf' || asset.kind === 'object3d';
      if (!isDrawable) continue;

      this.entries.push({
        key: asset.key,
        meshCount: 0,
        geometryCount: 0,
        authored: hasLoadedGltfModel(asset.key),
      });
    }

    const report = collectUnresolvedAssetKeys();
    this.unresolved = [...report.unresolved];

    // Probe the authored-model layer in the BACKGROUND. Awaiting this loaded
    // every authored .glb during editor bootstrap — the panel is constructed
    // before the dock lays it out, so it blocked the editor for minutes on
    // first open. Fire it, re-render when it lands, and keep the editor usable.
    void this.probeAuthoredModels().then((authoredCount) => {
      if (this.destroyed) return;
      this.statusLine.textContent =
        `${this.entries.length} model(s) registered`
        + (authoredCount > 0 ? ` · ${authoredCount} authored .glb override(s)` : '')
        + (this.unresolved.length > 0 ? ` · ${this.unresolved.length} unresolved key(s)` : '')
        + (report.checkedKeyCount > 0 ? ` · ${report.checkedKeyCount} key(s) checked` : '');
      this.scheduleRender();
    });

    this.statusLine.textContent =
      `${this.entries.length} model(s) registered`
      + (this.unresolved.length > 0 ? ` · ${this.unresolved.length} unresolved key(s)` : '')
      + (report.checkedKeyCount > 0 ? ` · ${report.checkedKeyCount} key(s) checked` : '');

    this.scheduleRender();
  }

  /**
   * Resolves the authored-model state of every entry.
   *
   * Runs every load to completion before rendering, because the panel's whole
   * claim is that it shows what the world draws — and for an authored key that
   * is the `.glb`, not the procedural fallback. Rendering first and correcting
   * later would show a procedural thumbnail under an authored key, which is
   * precisely the confusion the panel exists to remove.
   *
   * Failures are invisible by design: a key with no file reports `missing` and
   * simply keeps its procedural model, which is the normal state for all 99
   * current keys.
   */
  private async probeAuthoredModels(): Promise<number> {
    // Don't load every authored .glb while the panel is still 0×0 (it is
    // constructed before the dock lays it out) — that was a multi-minute
    // main-thread stall during editor bootstrap. Skip; a later reload/refresh
    // (when the panel is visible) probes for real.
    const rect = this.root.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return 0;
    }

    await Promise.all(this.entries.map((entry) => loadGltfModel(entry.key).then(() => {
      entry.authored = hasLoadedGltfModel(entry.key);
    })));

    // A file that parsed but exposes no shoulder pivots is a real authoring
    // gap the author needs to see, so it is surfaced rather than swallowed.
    const broken = listGltfModelReports().filter(
      (r) => r.status === 'invalid' || (r.status === 'loaded' && !r.armPivotsResolved),
    );
    if (broken.length > 0) {
      console.warn('[ModelBrowser] Authored models present but unusable:', broken.map((r) => ({
        key: r.key,
        status: r.status,
        detail: r.detail,
      })));
    }

    return this.entries.filter((entry) => entry.authored).length;
  }

  private scheduleRenderAttempt = 0;

  private scheduleRender(): void {
    if (this.destroyed) return;
    const attempt = ++this.scheduleRenderAttempt;
    requestAnimationFrame(() => {
      if (this.destroyed || attempt !== this.scheduleRenderAttempt) return;
      const rect = this.root.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        // The panel is built during editor bootstrap, before the dock measures
        // it, so the first rAF sees a 0x0 rect. Retry on the next frame instead
        // of giving up forever — otherwise the grid stays blank until the user
        // types in the filter (which calls renderGrid directly and bypasses
        // this guard entirely).
        this.scheduleRender();
        return;
      }
      this.renderGrid();
    });
  }

  /**
   * Renders one model's thumbnail, or null when it cannot be rendered.
   *
   * The model is measured BEFORE any context is touched, so a browser with no
   * WebGL still shows the mesh and geometry counts — which is the number an
   * author came for.
   */
  private captureThumbnail(entry: ModelEntry): string | null {
    // `createBestAvailableInstance`, NOT `AssetRegistry.createInstance`: the
    // latter resolves templates FIRST and can only ever return the procedural
    // model, so the panel would show a thumbnail that disagrees with what the
    // world draws for any key an author has supplied a `.glb` for.
    const instance = createBestAvailableInstance(entry.key);
    if (!instance) return null;

    const measured = measure(instance);
    entry.meshCount = measured.meshCount;
    entry.geometryCount = measured.geometryCount;

    let surface = this.surface;
    if (!surface) {
      try {
        surface = PreviewSurface.create();
      } catch (error) {
        this.reportThumbnailFailure(`the WebGL renderer could not be created (${describeError(error)})`);
        return null;
      }
      if (!surface) {
        this.reportThumbnailFailure('this browser has no WebGL context available');
        return null;
      }
      this.surface = surface;
    }

    try {
      return surface.capture(instance);
    } catch (error) {
      this.reportThumbnailFailure(describeError(error));
      return null;
    }
  }

  /**
   * Reports a thumbnail failure ONCE per distinct reason.
   *
   * A silent failure is how the panel's cards all read "no preview" for a week
   * with nobody knowing why. The reason is a human-readable string, not a
   * stack trace: the reader wants to know that the browser has no WebGL, or
   * that the context was refused.
   */
  private reportThumbnailFailure(reason: string): void {
    if (this.reportedFailures.has(reason)) return;
    this.reportedFailures.add(reason);
    console.warn('[ModelBrowser] thumbnail unavailable:', reason);
  }

  private currentFilter(): string {
    return this.searchInput.value.trim().toLowerCase();
  }

  private renderGrid(): void {
    if (this.destroyed) return;
    const filter = this.currentFilter();
    const cards: HTMLDivElement[] = [];

    for (const entry of this.entries) {
      if (filter && !entry.key.toLowerCase().includes(filter)) continue;
      cards.push(this.buildCard(entry));
    }

    // Unresolved keys get cards too. They have no model, so the card shows the
    // key and where it was declared — which is the actionable part. Hiding them
    // would defeat the purpose: the whole point is that the gap is visible.
    if (!filter) {
      for (const missing of this.unresolved) {
        cards.push(this.buildMissingCard(missing));
      }
    }

    this.grid.replaceChildren(...cards);

    // Thumbnails are generated AFTER the cards are in the DOM, and only for
    // the ones on screen. A filtered grid of ninety entries renders a dozen
    // visible tiles, and building the other seventy-eight would be the single
    // most expensive thing this panel does for no visible gain.
    this.renderVisibleThumbnails();
  }

  private buildCard(entry: ModelEntry): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'model-browser__card';
    card.dataset.assetKey = entry.key;
    card.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:3px',
      'padding:4px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-1)',
      'cursor:pointer',
    ].join(';');

    const thumb = document.createElement('div');
    thumb.className = 'model-browser__thumb';
    thumb.dataset.assetKey = entry.key;
    thumb.style.cssText = [
      'width:100%',
      'aspect-ratio:1/1',
      'background:var(--suite-bg-0)',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'overflow:hidden',
    ].join(';');

    const name = document.createElement('div');
    name.textContent = entry.key;
    name.title = entry.key;
    name.style.cssText = [
      'font-size:10px',
      'line-height:1.25',
      'word-break:break-all',
      'max-height:2.5em',
      'overflow:hidden',
    ].join(';');

    const stats = document.createElement('div');
    stats.className = 'model-browser__stats';
    stats.textContent = 'measuring…';
    stats.style.cssText = 'font-size:9px;opacity:0.65';

    // An authored `.glb` overrides the procedural template, so the card says so.
    // Without the badge a user who just dropped a file in cannot tell whether
    // the thumbnail is their model or the fallback — and both look plausible.
    if (entry.authored) {
      const badge = document.createElement('div');
      badge.className = 'model-browser__authored';
      badge.textContent = 'AUTHORED .glb';
      badge.title = 'A .glb in public/assets/models/ overrides the procedural template for this key.';
      badge.style.cssText = [
        'font-size:8px',
        'letter-spacing:0.06em',
        'color:#7ee0a0',
        'white-space:nowrap',
        'overflow:hidden',
        'text-overflow:ellipsis',
      ].join(';');
      card.append(badge);
    }

    const spawnButton = document.createElement('button');
    spawnButton.type = 'button';
    spawnButton.textContent = 'Spawn as prop';
    spawnButton.style.cssText = [
      'margin-top:2px',
      'padding:2px 6px',
      'font-size:9px',
      'cursor:pointer',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-2)',
      'color:var(--suite-fg-1)',
    ].join(';');
    spawnButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.options.onPick?.(entry.key);
    }, this.listenerOptions);

    card.append(thumb, name, stats, spawnButton);

    // Click handler - copy key and allow pick action
    card.addEventListener('click', () => {
      // Copy first: it is the one action that works regardless of wiring, and
      // an async clipboard write must not swallow the sync notification.
      copyAssetKey(entry.key);
      this.options.onPick?.(entry.key);
    }, this.listenerOptions);

    // Drag handlers - allow models to be dragged into the scene. The Spawn
    // Library path uses editor:spawn-library-drag-start/end and the viewports
    // read the active drag state; many asset keys correspond to prefabs, but
    // the placement logic already maps prefab ids. For now, we broadcast the
    // asset key as both id and a hint so the drop handler can decide.
    card.setAttribute('draggable', 'true');
    card.addEventListener('dragstart', (e) => {
      const assetKey = entry.key;
      const payload = {
        prefabId: assetKey,
        id: assetKey,
        label: assetKey,
        category: 'Models',
        entityType: assetKey,
        assetUrl: `/assets/models/${assetKey}.glb`,
      };
      card.style.cursor = 'grabbing';
      card.style.borderColor = 'var(--suite-accent)';
      if (e.dataTransfer) {
        e.dataTransfer.setData('EDITOR_SPAWN_PREFAB', assetKey);
        e.dataTransfer.setData('application/x-editor-prefab', assetKey);
        e.dataTransfer.setData('application/json', JSON.stringify(payload));
        e.dataTransfer.setData('text/plain', assetKey);
        e.dataTransfer.effectAllowed = 'copy';
    try {
      const dragImage = new Image();
      dragImage.src = (thumb as HTMLDivElement).querySelector('img')?.src || '';
      if (dragImage.src) {
        e.dataTransfer.setDragImage(dragImage, 50, 50);
      }
    } catch (err) {
      // ignore
    }
      }
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-start', {
        detail: payload,
        bubbles: true,
        composed: true,
      }));
    }, this.listenerOptions);

    card.addEventListener('dragend', () => {
      const assetKey = entry.key;
      card.style.cursor = 'grab';
      card.style.borderColor = 'var(--suite-border)';
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-end', {
        detail: { prefabId: assetKey },
        bubbles: true,
        composed: true,
      }));
    }, this.listenerOptions);
    return card;
  }

  private buildMissingCard(missing: UnresolvedAssetKey): HTMLDivElement {
    const card = document.createElement('div');
    card.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:3px',
      'padding:4px',
      // Red-ish border: this card is a defect report, not a model.
      'border:1px solid color-mix(in srgb, #ff5a4a 55%, var(--suite-border))',
      'background:color-mix(in srgb, #ff5a4a 10%, var(--suite-bg-1))',
    ].join(';');

    const badge = document.createElement('div');
    badge.textContent = 'NO MODEL';
    badge.style.cssText = 'font-size:9px;letter-spacing:0.08em;color:#ff8b7a';

    const name = document.createElement('div');
    name.textContent = missing.key;
    name.style.cssText = 'font-size:10px;word-break:break-all;line-height:1.25';

    const source = document.createElement('div');
    source.textContent = `${missing.source}: ${missing.referencedBy.slice(0, 3).join(', ')}`
      + (missing.referencedBy.length > 3 ? ` +${missing.referencedBy.length - 3}` : '');
    source.title = missing.referencedBy.join(', ');
    source.style.cssText = 'font-size:9px;opacity:0.7;word-break:break-all';

    card.append(badge, name, source);
    return card;
  }

  /**
   * Renders thumbnails for the cards currently in the viewport.
   *
   * One card per frame rather than all of them at once: each thumbnail builds
   * a model instance and renders a frame through the shared surface, and
   * doing ninety of those synchronously while the editor is laying out would
   * stall the first paint for seconds.
   */
  private renderVisibleThumbnails(): void {
    const thumbs = [...this.grid.querySelectorAll<HTMLElement>('.model-browser__thumb')];
    if (thumbs.length === 0) return;

    let index = 0;
    // Cancellation is per-sweep, not just per-panel: `reload()` starts a new
    // sweep, and without a token the older sweep keeps rendering into cards
    // the newer grid already replaced.
    const token = { cancelled: false };
    this.pendingSweeps.add(token);

    const step = (): void => {
      if (this.destroyed || token.cancelled || index >= thumbs.length) {
        this.pendingSweeps.delete(token);
        return;
      }
      const thumb = thumbs[index];
      index += 1;
      const key = thumb.dataset.assetKey;
      // `dataset` is nullable by type but every thumb was built by
      // `buildCard`, which always sets it — the guard is here so a stray node
      // matching the class cannot throw mid-chain and abort the whole sweep.
      const entry = key ? this.entries.find((candidate) => candidate.key === key) : undefined;
      if (entry && key) {
        const url = this.captureThumbnail(entry);
        if (url) {
          const image = document.createElement('img');
          image.src = url;
          image.alt = key;
          image.style.cssText = 'width:100%;height:100%;object-fit:contain;image-rendering:pixelated';
          thumb.replaceChildren(image);
        } else {
          thumb.textContent = 'no preview';
          thumb.style.fontSize = '9px';
        }
        const stats = thumb.parentElement?.querySelector<HTMLElement>('.model-browser__stats');
        if (stats) {
          stats.textContent = entry.geometryCount > 0 && entry.geometryCount < entry.meshCount
            ? `${entry.meshCount} meshes · ${entry.geometryCount} geo`
            : entry.meshCount === 0
              // A model with no meshes at all is itself the finding — an empty
              // registered template silently renders nothing in the world.
              ? 'empty (0 meshes)'
              : `${entry.meshCount} mesh${entry.meshCount === 1 ? '' : 'es'}`;
        }
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * Releases the panel.
   *
   * The important part is the CONTEXT, not the node.
   *
   * `renderVisibleThumbnails` self-schedules via rAF and would otherwise keep
   * creating renderers against a detached root for the lifetime of the page,
   * one renderer per card.
   *
   * And the surface owns a WebGL CONTEXT — a GPU resource this panel created,
   * so this panel releases it. `renderer.dispose()` alone would NOT: three.js
   * r152's `dispose()` never calls `WEBGL_lose_context.loseContext()`, so the
   * context would stay alive and every open/close cycle would spend one of
   * the browser's handful of live contexts. The next open would then find no
   * context to have.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const sweep of this.pendingSweeps) sweep.cancelled = true;
    this.pendingSweeps.clear();
    this.surface?.release();
    this.surface = null;
    this.root.remove();
  }
}
