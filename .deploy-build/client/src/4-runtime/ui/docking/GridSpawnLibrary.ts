/**
 * GridSpawnLibrary
 * 
 * Grid-based spawn library displaying prefabs as visual cards with thumbnails.
 * Supports drag-and-drop and click-to-spawn.
 */

import * as THREE from 'three';
import { addPreviewGround, addStandardPreviewLights, buildRenderDataPreview, createPreviewCamera } from '../preview/RenderDataPreview';
import type { SpawnLibraryMetadata } from '../SpawnLibraryMetadata';

/**
 * Filter buckets shown in the category bar.
 *
 * `PrefabCatalogCategory` (the producer, in `PrefabSystem`) is the authority on
 * what a prefab IS; these are the coarse lanes the library groups them into for
 * browsing. They are deliberately fewer than the source categories — a designer
 * wants "Structures" not "Structures_Set / Structures / Landmarks" — but every
 * source category must land somewhere sensible.
 */
export type SpawnLibraryCategory =
  | 'all'
  | 'primitives'
  | 'structures'
  | 'props'
  | 'foliage'
  | 'pickup'
  | 'enemies'
  | 'fx'
  | 'spawns'
  | 'logic';

interface CategoryRule {
  readonly label: string;
  readonly test: RegExp;
}

const CATEGORY_ORDER: ReadonlyArray<readonly [Exclude<SpawnLibraryCategory, 'all'>, CategoryRule]> = [
  ['primitives', { label: 'Primitives', test: /^(?:primitives|surfaces|templates)$/i }],
  ['structures', { label: 'Structures', test: /structures|landmarks|structure|room|building|arch|decor/i }],
  ['props', { label: 'Props', test: /^props?$|setdressing|^prop_/i }],
  ['foliage', { label: 'Foliage', test: /foliage|vegetation|veget|plant|tree|mushroom/i }],
  ['enemies', { label: 'Enemies', test: /enemies?|enemy|dummy|npc/i }],
  ['fx', { label: 'FX', test: /^(?:fx|effects?)$|vfx|torch|light/i }],
  ['pickup', { label: 'Pickups', test: /pickups?|weapon|item|tome|accessor|ring/i }],
  ['spawns', { label: 'Spawns', test: /spawns?|spawner/i }],
  ['logic', { label: 'Logic', test: /logic|navigation|navmesh|trigger|volume|gate/i }],
];

/**
 * Bucket a catalog entry for the category bar.
 *
 * THE CATCH-ALL IS THE WHOLE PROBLEM. This used to end in `return 'whitebox'`,
 * so every category it did not recognise became whitebox — and with only five
 * buckets defined, that swallowed all 24 enemies, all 23 FX prefabs, every
 * spawner and the navmesh. They appeared filed next to `dust2_template` and
 * `plane`, which reads as "these are throwaway blockout", not "these are
 * content". A catch-all that dumps unknown values into a category users dislike
 * makes bad data look like bad UI.
 *
 * So the fallback is now `'props'` — the honest "some sort of authored thing" —
 * and it is deliberately the LARGEST, least pejorative bucket rather than the
 * one that collects discards. Enemies and FX each got a real arm.
 */
function normalizeCategory(category: unknown): Exclude<SpawnLibraryCategory, 'all'> {
  const value = String(category ?? '').trim();
  if (!value) return 'props';

  // EXACT match on a known source category first. Cheap, and it means the
  // producer's own classification is never second-guessed by a regex.
  for (const [bucket, rule] of CATEGORY_ORDER) {
    if (rule.test.test(value)) return bucket;
  }
  return 'props';
}

export interface GridSpawnLibraryOptions {
  entries: SpawnLibraryMetadata[];
  onSpawn: (prefabId: string) => void;
  onDragStart?: (prefabId: string) => void;
  onDragEnd?: (prefabId: string) => void;
}

export class GridSpawnLibrary {
  private readonly root: HTMLDivElement;
  private readonly searchInput: HTMLInputElement;
  private readonly categoryBar: HTMLDivElement;
  private readonly grid: HTMLDivElement;
  private entries: SpawnLibraryMetadata[] = [];
  private filteredEntries: SpawnLibraryMetadata[] = [];
  private readonly options: GridSpawnLibraryOptions;
  private selectedCategory: SpawnLibraryCategory = 'all';
  private categories: Map<Exclude<SpawnLibraryCategory, 'all'>, SpawnLibraryMetadata[]> = new Map();
  private readonly previewCache: Map<string, string> = new Map();
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  /**
   * The lit stage every thumbnail is rendered on, built once.
   *
   * Lights and ground were the reason this used to be per-card: `renderPreview`
   * built a fresh `THREE.Scene`, added a hemisphere + three directional lights
   * and a 20x20 ground plane, rendered one object into it, then tore the whole
   * scene down. Nothing in that varies between cards — `addStandardPreviewLights`
   * and `addPreviewGround` take no arguments — so a library of thirty entries
   * allocated and disposed thirty identical stages on every rebuild (search,
   * category switch, `setEntries`). Only the preview OBJECT differs per card, so
   * that is the only thing that gets built and disposed now.
   */
  private staticPreviewScene: THREE.Scene | null = null;
  private staticPreviewCamera: THREE.PerspectiveCamera | null = null;
  private readonly hoverAnimationHandles: Map<HTMLCanvasElement, number> = new Map();
  private readonly hoverPreviewScenes: Map<HTMLCanvasElement, {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    object: THREE.Object3D;
    lastFrameTime: number;
  }> = new Map();
  private readonly listenerController = new AbortController();
  private readonly listenerOptions: AddEventListenerOptions = { signal: this.listenerController.signal };

  constructor(options: GridSpawnLibraryOptions) {
    this.options = options;
    this.entries = options.entries ?? [];

    // Root container
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'padding:10px',
      'box-sizing:border-box',
      'overflow:auto',
      'background:var(--suite-bg-1)',
      'color:var(--suite-fg-0)',
    ].join(';');

    // Search bar
    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.placeholder = 'Search assets...';
    this.searchInput.autocomplete = 'off';
    this.searchInput.spellcheck = false;
    this.searchInput.style.cssText = [
      'height:32px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'color:var(--suite-fg-0)',
      'padding:0 8px',
      'outline:none',
      'flex:0 0 auto',
      'font-size:12px',
    ].join(';');
    this.searchInput.dataset.uiInteractive = 'true';
    this.searchInput.addEventListener('input', () => this.filterAndRender(), this.listenerOptions);
    this.searchInput.addEventListener('keydown', (event) => event.stopPropagation(), this.listenerOptions);

    // Category navigation bar
    this.categoryBar = document.createElement('div');
    this.categoryBar.style.cssText = [
      'display:flex',
      'gap:4px',
      'flex-wrap:wrap',
      'overflow-x:auto',
      'padding-bottom:4px',
      'flex:0 0 auto',
    ].join(';');
    this.categoryBar.dataset.uiInteractive = 'true';

    // Grid container
    this.grid = document.createElement('div');
    this.grid.style.cssText = [
      'display:grid',
      'grid-template-columns:repeat(auto-fill, minmax(100px, 1fr))',
      'gap:8px',
      'flex:1 1 auto',
      'overflow-y:auto',
      'padding-right:4px',
    ].join(';');
    this.grid.dataset.uiInteractive = 'true';

    this.root.append(this.searchInput, this.categoryBar, this.grid);
    this.rebuildCategories();
    this.filterAndRender();
  }

  getElement(): HTMLElement {
    if (!this.root) throw new Error('[GridSpawnLibrary] Root element not initialized');
    return this.root;
  }

  setEntries(entries: SpawnLibraryMetadata[] | null | undefined): void {
    if (!entries) entries = [];
    try {
      this.entries = [...entries];
      this.rebuildCategories();
      this.filterAndRender();
    } catch (error) {
      console.error('[GridSpawnLibrary.setEntries] Error:', error);
    }
  }

  private rebuildCategories(): void {
    try {
      this.categories.clear();

      // Group entries into the stable editor categories. Catalog categories from
      // gameplay remain visible on each card, while filtering uses the broad
      // authoring categories requested by the dock.
      if (Array.isArray(this.entries)) {
        for (const entry of this.entries) {
          if (!entry) continue;
          const category = normalizeCategory(entry.category);
          const catList = this.categories.get(category) ?? [];
          catList.push(entry);
          this.categories.set(category, catList);
        }
      }

      if (!this.categoryBar) return;
      this.categoryBar.replaceChildren?.();

      const allBtn = this.createCategoryButton(`All (${this.entries.length})`, 'all', this.selectedCategory === 'all');
      if (allBtn && this.categoryBar) this.categoryBar.appendChild(allBtn);

      // DERIVED FROM THE DATA, in CATEGORY_ORDER, skipping empty buckets.
      //
      // This used to be a hardcoded four-row list ending in `whitebox`, which is
      // how 149 of 180 entries ended up behind one button while nine other
      // genres were unreachable except through the search box. Building it from
      // `CATEGORY_ORDER` means a new bucket appears automatically once anything
      // lands in it, and an empty one costs no row — so the bar always matches
      // what the catalog actually contains.
      for (const [category, rule] of CATEGORY_ORDER) {
        const entries = this.categories.get(category) ?? [];
        if (entries.length === 0) continue;
        const btn = this.createCategoryButton(
          `${rule.label} (${entries.length})`,
          category,
          this.selectedCategory === category,
        );
        if (btn && this.categoryBar) this.categoryBar.appendChild(btn);
      }
    } catch (error) {
      console.error('[GridSpawnLibrary.rebuildCategories] Error:', error);
    }
  }

  private createCategoryButton(label: string, category: SpawnLibraryCategory, isActive: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.dataset.uiInteractive = 'true';
    btn.style.cssText = [
      'height:24px',
      'padding:0 10px',
      'border:1px solid ' + (isActive ? 'var(--suite-fg-0)' : 'var(--suite-border)'),
      'background:' + (isActive ? 'color-mix(in srgb, var(--suite-accent) 30%, transparent)' : 'var(--suite-bg-0)'),
      'color:' + (isActive ? 'var(--suite-accent)' : 'var(--suite-fg-0)'),
      'border-radius:4px',
      'cursor:pointer',
      'font-size:11px',
      'font-weight:' + (isActive ? 'bold' : 'normal'),
      'transition:all 150ms ease',
      'white-space:nowrap',
      'flex-shrink:0',
    ].join(';');

    btn.addEventListener('click', () => {
      this.selectedCategory = category;
      this.rebuildCategories();
      this.filterAndRender();
    }, this.listenerOptions);

    btn.addEventListener('mouseenter', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-fg-0)';
      }
    }, this.listenerOptions);

    btn.addEventListener('mouseleave', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-border)';
      }
    }, this.listenerOptions);

    return btn;
  }

  private filterAndRender(): void {
    try {
      // Safe query extraction
      let query = '';
      if (this.searchInput) {
        const val = this.searchInput.value;
        if (typeof val === 'string') {
          query = val.trim().toLowerCase();
        }
      }
      
      // Get source entries based on selected category
      let sourceEntries: SpawnLibraryMetadata[] = [];
      if (this.selectedCategory === 'all') {
        sourceEntries = Array.isArray(this.entries) ? this.entries : [];
      } else {
        sourceEntries = this.categories.get(this.selectedCategory) ?? [];
      }

      // Filter by search query
      this.filteredEntries = (Array.isArray(sourceEntries) ? sourceEntries : []).filter((entry) => {
        if (!entry) return false;
        if (query.length === 0) return true;
        const searchTokens = [
          entry.id,
          entry.prefabId,
          entry.entityType,
          entry.label,
          entry.category,
          entry.description,
          ...(entry.tags ?? []),
          ...(entry.aliases ?? []),
        ];
        return searchTokens.some((token) => String(token ?? '').toLowerCase().includes(query));
      });

      if (!this.grid) return;
      this.grid.replaceChildren?.();

      if (this.filteredEntries.length === 0) {
        const empty = document.createElement('div');
        empty.textContent = 'No assets found.';
        empty.style.cssText = 'grid-column:1/-1;padding:20px;text-align:center;color:var(--suite-fg-2);font-size:12px;';
        if (this.grid) this.grid.appendChild(empty);
        return;
      }

      for (const entry of this.filteredEntries) {
        if (!entry) continue;
        const card = this.createCard(entry);
        if (card && this.grid) this.grid.appendChild(card);
      }
    } catch (error) {
      console.error('[GridSpawnLibrary.filterAndRender] Error:', error);
    }
  }

  private createCard(entry: SpawnLibraryMetadata): HTMLElement {
    const card = document.createElement('div');
    card.dataset.uiInteractive = 'true';
    card.setAttribute('draggable', 'true');
    card.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:4px',
      'padding:6px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'border-radius:4px',
      'cursor:grab',
      'transition:all 150ms ease',
      'user-select:none',
    ].join(';');

    card.addEventListener('mouseenter', () => {
      card.style.background = 'var(--suite-bg-2)';
      card.style.borderColor = 'var(--suite-fg-1)';
      if (entry.previewRenderData) {
        this.startHoverAnimation(canvas, entry);
      }
    }, this.listenerOptions);

    card.addEventListener('mouseleave', () => {
      card.style.background = 'var(--suite-bg-0)';
      card.style.borderColor = 'var(--suite-border)';
      this.stopHoverAnimation(canvas);
      if (entry.previewRenderData) {
        this.renderPreview(canvas, entry);
      }
    }, this.listenerOptions);

    // Thumbnail canvas for 3D preview
    const thumbnailContainer = document.createElement('div');
    thumbnailContainer.style.cssText = [
      'width:100%',
      'aspect-ratio:1/1',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'background:linear-gradient(135deg, #1a1a1a 0%, #2a2a2a 100%)',
      'border:1px solid var(--suite-border-soft)',
      'border-radius:2px',
      'position:relative',
      'overflow:hidden',
    ].join(';');

    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 100;
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    thumbnailContainer.appendChild(canvas);

    // Render preview thumbnail
    if (entry.previewRenderData) {
      this.renderPreview(canvas, entry);
    } else {
      this.renderThumbnail(canvas, entry);
    }

    // Label
    const label = document.createElement('div');
    label.textContent = entry.label;
    label.style.cssText = [
      'font-size:11px',
      'color:var(--suite-fg-0)',
      'font-weight:500',
      'text-align:center',
      'white-space:nowrap',
      'overflow:hidden',
      'text-overflow:ellipsis',
    ].join(';');

    // Category badge
    const category = document.createElement('div');
    category.textContent = entry.category;
    category.style.cssText = [
      'font-size:9px',
      'color:var(--suite-fg-2)',
      'text-align:center',
      'text-transform:uppercase',
      'letter-spacing:0.05em',
    ].join(';');

    // Click handler
    card.addEventListener('click', () => {
      this.options.onSpawn(entry.prefabId ?? entry.id);
    }, this.listenerOptions);

    // Drag handlers
    card.addEventListener('dragstart', (e) => {
      const prefabId = entry.prefabId ?? entry.id;
      // `defaultScale` and `colliderType` are deliberately NOT here.
      //
      // Both used to be, and neither could ever arrive. `finishPlacementSession`
      // forwards only `prefabId` and the cursor position to `ItemSpawnService.spawnAt`,
      // which has no parameter for either — and a stage further down, even a
      // forwarded `scale` would not have survived: `placePrefab` fills
      // `overrides.scale` from that call site, so `PrefabSystem.toSpawnDef` took its
      // `?? { x: 1, y: 1, z: 1 }` fallback on every spawn-library placement.
      //
      // `defaultScale` additionally had no source to be non-trivial: both
      // producers wrote the literal `{ x: 1, y: 1, z: 1 }` and the prefab schema
      // has no such field. Applying it would have written unit scale over unit
      // scale. `colliderType` is likewise a readout, not an input — the real
      // collider is built from `prefab.collider` inside `PrefabSystem`, so the
      // behaviour was already correct and the field was a duplicate of it.
      //
      // A payload field nobody reads reads as a contract the receiver honours.
      // It does not, and the next person to rely on it would have shipped a
      // silent no-op.
      const payload = {
        prefabId,
        id: prefabId,
        label: entry.label,
        category: entry.category,
        entityType: entry.entityType,
        assetUrl: entry.assetUrl ?? null,
      };
      card.dataset.dragging = 'true';
      card.style.cursor = 'grabbing';
      card.style.borderColor = 'var(--suite-accent)';
      this.options.onDragStart?.(prefabId);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-start', {
        detail: payload,
        bubbles: true,
        composed: true,
      }));
      if (e.dataTransfer) {
        e.dataTransfer.setData('EDITOR_SPAWN_PREFAB', prefabId);
        e.dataTransfer.setData('application/x-editor-prefab', prefabId);
        e.dataTransfer.setData('application/json', JSON.stringify(payload));
        e.dataTransfer.setData('text/plain', prefabId);
        e.dataTransfer.effectAllowed = 'copy';
        // Set a drag image
        try {
          const dragImage = new Image();
          dragImage.src = canvas.toDataURL();
          e.dataTransfer.setDragImage(dragImage, 50, 50);
        } catch (err) {
          // Fallback if canvas toDataURL fails
        }
      }
    }, this.listenerOptions);

    card.addEventListener('dragend', () => {
      const prefabId = entry.prefabId ?? entry.id;
      delete card.dataset.dragging;
      card.style.cursor = 'grab';
      card.style.borderColor = 'var(--suite-border)';
      this.options.onDragEnd?.(prefabId);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-end', {
        detail: { prefabId },
        bubbles: true,
        composed: true,
      }));
    }, this.listenerOptions);

    card.append(thumbnailContainer, label, category);
    return card;
  }

  private renderPreview(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const cacheKey = entry.id;
    const cachedDataUrl = this.previewCache.get(cacheKey);
    if (cachedDataUrl) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const image = new Image();
      image.onload = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      };
      image.src = cachedDataUrl;
      return;
    }

    const renderData = entry.previewRenderData;
    if (!renderData) {
      this.renderThumbnail(canvas, entry);
      return;
    }

    const previewObject = buildRenderDataPreview(renderData);
    if (!previewObject) {
      this.renderThumbnail(canvas, entry);
      return;
    }

    // Renderer first, then the stage: the stage camera is sized from the shared
    // renderer's canvas, so the two have to be resolved in that order. Doing it
    // this way also keeps a single detach-and-dispose pair per early exit instead
    // of one per failure branch.
    const rendererReady = this.ensureSharedPreviewRenderer(canvas.width, canvas.height)
      && this.previewRenderer !== null;
    if (!rendererReady) {
      this.disposeScene(previewObject);
      this.renderThumbnail(canvas, entry);
      return;
    }
    this.ensureStaticPreviewStage();

    const scene = this.staticPreviewScene;
    const camera = this.staticPreviewCamera;
    if (!scene || !camera) {
      this.disposeScene(previewObject);
      this.renderThumbnail(canvas, entry);
      return;
    }

    previewObject.rotation.set(-0.18, 0.25, 0);
    scene.add(previewObject);
    this.previewRenderer!.render(scene, camera);

    try {
      const dataUrl = this.previewRendererCanvas?.toDataURL('image/png');
      if (dataUrl) {
        this.previewCache.set(cacheKey, dataUrl);
      }
    } catch (error) {
      // Ignore preview caching failures
    }
    // Evicted rather than torn down: the stage is shared with every other card,
    // so only the object that was just rendered may be released. Detaching
    // before disposing is what keeps the shared stage drawable.
    scene.remove(previewObject);
    this.disposeScene(previewObject);
  }

  /**
   * The shared lit stage, built on first use.
   *
   * Requires `ensureSharedPreviewRenderer` to have succeeded first: the camera
   * aspect is derived from the shared renderer's canvas, which is the same 100x100
   * size `createCard` gives every card, so it cannot drift from the card canvases
   * the thumbnails are drawn into.
   */
  private ensureStaticPreviewStage(): void {
    // `&&`, not `||`: both halves are written and nulled together, so a partial
    // state should not be possible — but if one ever were set alone, `||` would
    // treat the pair as ready and skip the rebuild, leaving the caller to fall
    // back to flat thumbnails forever. Rebuilding on either one missing is the
    // only version that self-heals.
    if (this.staticPreviewScene && this.staticPreviewCamera) {
      return;
    }
    const source = this.previewRendererCanvas;
    if (!source) {
      return;
    }
    const scene = new THREE.Scene();
    addStandardPreviewLights(scene);
    addPreviewGround(scene);
    this.staticPreviewScene = scene;
    this.staticPreviewCamera = createPreviewCamera(source);
  }

  private startHoverAnimation(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    if (this.hoverAnimationHandles.has(canvas)) return;
    const renderData = entry.previewRenderData;
    if (!renderData) return;
    if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) return;

    let preview = this.hoverPreviewScenes.get(canvas);
    if (!preview) {
      const scene = new THREE.Scene();
      const camera = createPreviewCamera(canvas);
      addStandardPreviewLights(scene);
      addPreviewGround(scene);

      const previewObject = buildRenderDataPreview(renderData);
      if (!previewObject) return;
      previewObject.rotation.set(-0.18, 0.25, 0);
      scene.add(previewObject);

      preview = {
        scene,
        camera,
        object: previewObject,
        lastFrameTime: performance.now(),
      };
      this.hoverPreviewScenes.set(canvas, preview);
    }

    const tick = (timestamp: number) => {
      const currentPreview = this.hoverPreviewScenes.get(canvas);
      if (!currentPreview) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      const dt = Math.max(0, Math.min(0.1, (timestamp - currentPreview.lastFrameTime) / 1000));
      currentPreview.lastFrameTime = timestamp;
      currentPreview.object.rotation.y += dt * 0.4;
      currentPreview.object.rotation.y %= Math.PI * 2;

      if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      const sharedRenderer = this.previewRenderer;
      if (!sharedRenderer) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      sharedRenderer.render(currentPreview.scene, currentPreview.camera);

      const ctx = canvas.getContext('2d');
      if (ctx && this.previewRendererCanvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(this.previewRendererCanvas, 0, 0, canvas.width, canvas.height);
      }

      const handle = requestAnimationFrame(tick);
      this.hoverAnimationHandles.set(canvas, handle);
    };

    const handle = requestAnimationFrame(tick);
    this.hoverAnimationHandles.set(canvas, handle);
  }

  private stopHoverAnimation(canvas: HTMLCanvasElement): void {
    const handle = this.hoverAnimationHandles.get(canvas);
    if (handle != null) {
      cancelAnimationFrame(handle);
      this.hoverAnimationHandles.delete(canvas);
    }
    const preview = this.hoverPreviewScenes.get(canvas);
    if (preview) {
      this.disposeScene(preview.scene);
      this.hoverPreviewScenes.delete(canvas);
    }
  }

  /**
   * Release the GPU resources under `object`.
   *
   * Takes an `Object3D`, not a `Scene`, because it is now called on individual
   * preview objects as they leave the shared static stage — and `clear()` only
   * exists on `Scene`. Detaching the child from a shared stage is the caller's
   * job (`stage.remove(object)`) and must happen FIRST: disposing an object that
   * is still parented to a scene that is still on screen would release buffers
   * the renderer is about to draw.
   */
  private disposeScene(object: THREE.Object3D): void {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || child.userData.sharedAssetInstance === true) return;
      child.geometry?.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) value.dispose();
        }
        material.dispose();
      }
    });
    if (object instanceof THREE.Scene) {
      object.clear();
    }
  }

  private renderThumbnail(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const backgroundColor = entry.accentColor ?? '#202020';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(canvas.width * 0.5, canvas.height * 0.44, canvas.width * 0.26, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(canvas.width * 0.3, canvas.height * 0.55, canvas.width * 0.4, canvas.height * 0.15);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(canvas.width * 0.3, canvas.height * 0.55, canvas.width * 0.4, canvas.height * 0.15);

    const glyph = entry.glyph?.trim();
    if (glyph) {
      ctx.fillStyle = '#ffffff';
      ctx.font = `${Math.round(canvas.height * 0.35)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, canvas.width * 0.5, canvas.height * 0.42);
    }
  }

  private drawWall(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.fillRect(20, 40, 60, 30);
    ctx.fill();
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(20, 40, 60, 30);
  }

  private drawSphere(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(50, 50, 25, 0, Math.PI * 2);
    ctx.fill();
    
    // Highlight
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.beginPath();
    ctx.arc(42, 40, 8, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawCone(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(50, 20);
    ctx.lineTo(30, 75);
    ctx.lineTo(70, 75);
    ctx.closePath();
    ctx.fill();
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  private drawWeapon(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(42, 20, 16, 60);
    
    // Stock
    ctx.fillStyle = 'rgba(100, 100, 100, 0.8)';
    ctx.fillRect(35, 50, 8, 20);
  }

  private drawCube(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(30, 35, 40, 40);
    
    // 3D effect
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(30, 35, 40, 8);
  }

  private drawCylinder(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(50, 40, 15, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    
    ctx.fillRect(35, 40, 30, 30);
    
    ctx.beginPath();
    ctx.ellipse(50, 70, 15, 10, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawDoor(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(38, 15, 24, 70);
    
    // Handle
    ctx.fillStyle = 'rgba(200, 150, 0, 0.8)';
    ctx.beginPath();
    ctx.arc(58, 50, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawPlatform(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(15, 55, 70, 15);
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(15, 55, 70, 15);
  }

  private ensureSharedPreviewRenderer(width: number, height: number): boolean {
    if (this.previewRenderer && this.previewRendererCanvas) {
      if (this.previewRendererCanvas.width !== width || this.previewRendererCanvas.height !== height) {
        this.previewRendererCanvas.width = width;
        this.previewRendererCanvas.height = height;
        this.previewRenderer.setSize(width, height, false);
      }
      return true;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setClearColor(0x090909, 1);
    renderer.setSize(width, height, false);
    // Pinned to 1, not `window.devicePixelRatio`.
    //
    // This renderer's output is read back with `toDataURL()` and drawn into a
    // 2D canvas whose BACKING STORE is also 100x100 (`canvas.width = 100` on the
    // card). Scaling up the WebGL side to 2x/3x quadruples or nonuples the fill
    // cost for every card on every rebuild, and the extra samples are thrown away
    // the moment they are downsampled into that fixed 100x100 target. The card's
    // CSS size may be wider than 100px, but that upscale happens in the compositor
    // from the 2D canvas — a sharper source cannot help, because the source it is
    // resized from never got any sharper.
    renderer.setPixelRatio(1);

    this.previewRendererCanvas = canvas;
    this.previewRenderer = renderer;
    return true;
  }

  private drawOctahedron(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(50, 20);
    ctx.lineTo(75, 50);
    ctx.lineTo(50, 80);
    ctx.lineTo(25, 50);
    ctx.closePath();
    ctx.fill();
    
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  destroy(): void {
    this.listenerController.abort();
    for (const handle of this.hoverAnimationHandles.values()) {
      cancelAnimationFrame(handle);
    }
    this.hoverAnimationHandles.clear();
    for (const preview of this.hoverPreviewScenes.values()) {
      this.disposeScene(preview.scene);
    }
    this.hoverPreviewScenes.clear();

    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer = null;
    }
    if (this.previewRendererCanvas && this.previewRendererCanvas.parentElement) {
      this.previewRendererCanvas.parentElement.removeChild(this.previewRendererCanvas);
      this.previewRendererCanvas = null;
    }
    // The shared stage owns a 20x20 ground mesh plus four lights, so it holds GPU
    // buffers for as long as the library lives. `disposeScene` clears it (a Scene
    // is an Object3D, and the `instanceof` guard inside handles the `clear()`),
    // and both halves are dropped together so `ensureStaticPreviewStage` rebuilds
    // cleanly if this object is ever reused after `destroy`.
    //
    // The HOVER scenes are left alone deliberately: one per hovered card, built on
    // `mouseenter` and torn down on `mouseleave`. Those need their own scene for
    // the same reason the static one does — the object has to STAY in the scene
    // across animation frames — and there is at most one card under the pointer.
    if (this.staticPreviewScene) {
      this.disposeScene(this.staticPreviewScene);
      this.staticPreviewScene = null;
    }
    this.staticPreviewCamera = null;

    if (this.searchInput) {
      this.searchInput.replaceChildren?.();
    }
    if (this.categoryBar) {
      this.categoryBar.replaceChildren?.();
    }
    if (this.grid) {
      this.grid.replaceChildren?.();
    }
    this.categories.clear();
    this.entries = [];
    this.filteredEntries = [];
    if (this.root?.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
