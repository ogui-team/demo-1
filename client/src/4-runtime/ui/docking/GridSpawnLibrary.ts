/**
 * GridSpawnLibrary
 * 
 * Grid-based spawn library displaying prefabs as visual cards with thumbnails.
 * Supports drag-and-drop and click-to-spawn.
 */

import * as THREE from 'three';
import { addPreviewGround, addStandardPreviewLights, buildRenderDataPreview, createPreviewCamera } from '../preview/RenderDataPreview';
import type { SpawnLibraryMetadata } from '../SpawnLibraryMetadata';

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
  private selectedCategory: string | null = null;
  private categories: Map<string, SpawnLibraryMetadata[]> = new Map();
  private readonly previewCache: Map<string, string> = new Map();
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  private readonly hoverAnimationHandles: Map<HTMLCanvasElement, number> = new Map();
  private readonly hoverPreviewScenes: WeakMap<HTMLCanvasElement, {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    object: THREE.Object3D;
    lastFrameTime: number;
  }> = new WeakMap();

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
    this.searchInput.type = 'text';
    this.searchInput.placeholder = 'Search prefabs...';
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
    if (this.searchInput) {
      this.searchInput.addEventListener('input', () => this.filterAndRender());
    }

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
      
      // Group entries by category
      if (Array.isArray(this.entries)) {
        for (const entry of this.entries) {
          if (!entry) continue;
          const category = (entry?.category || '').toString() || 'Uncategorized';
          if (!this.categories.has(category)) {
            this.categories.set(category, []);
          }
          const catList = this.categories.get(category);
          if (catList) {
            catList.push(entry);
          }
        }
      }

      // Rebuild category buttons
      if (!this.categoryBar) return;
      this.categoryBar.replaceChildren?.();
      
      // Add "All" button
      const allBtn = this.createCategoryButton('All', null, this.selectedCategory === null);
      if (allBtn && this.categoryBar) this.categoryBar.appendChild(allBtn);

      // Add category buttons
      const categoryEntries = Array.from(this.categories.entries()).sort();
      for (const [category, entries] of categoryEntries) {
        if (!category || !Array.isArray(entries)) continue;
        const btn = this.createCategoryButton(
          `${category} (${entries.length})`,
          category,
          this.selectedCategory === category
        );
        if (btn && this.categoryBar) this.categoryBar.appendChild(btn);
      }
    } catch (error) {
      console.error('[GridSpawnLibrary.rebuildCategories] Error:', error);
    }
  }

  private createCategoryButton(label: string, category: string | null, isActive: boolean): HTMLButtonElement {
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
    });

    btn.addEventListener('mouseenter', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-fg-0)';
      }
    });

    btn.addEventListener('mouseleave', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-border)';
      }
    });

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
      if (this.selectedCategory === null) {
        sourceEntries = Array.isArray(this.entries) ? this.entries : [];
      } else if (this.selectedCategory && this.categories.has(this.selectedCategory)) {
        sourceEntries = this.categories.get(this.selectedCategory) ?? [];
      }

      // Filter by search query
      this.filteredEntries = (Array.isArray(sourceEntries) ? sourceEntries : []).filter((entry) => {
        if (!entry) return false;
        if (query.length === 0) return true;
        const searchStr = `${entry.label ?? ''} ${entry.id ?? ''} ${entry.category ?? ''} ${entry.description ?? ''}`;
        return searchStr.toLowerCase().includes(query);
      });

      if (!this.grid) return;
      this.grid.replaceChildren?.();

      if (this.filteredEntries.length === 0) {
        const empty = document.createElement('div');
        empty.textContent = query.length > 0 
          ? 'No prefabs match the filter.' 
          : 'No prefabs in this category.';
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
    });

    card.addEventListener('mouseleave', () => {
      card.style.background = 'var(--suite-bg-0)';
      card.style.borderColor = 'var(--suite-border)';
      this.stopHoverAnimation(canvas);
      if (entry.previewRenderData) {
        this.renderPreview(canvas, entry);
      }
    });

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
      this.options.onSpawn(entry.id);
    });

    // Drag handlers
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      card.style.cursor = 'grabbing';
      this.options.onDragStart?.(entry.id);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-start', {
        detail: { prefabId: entry.id },
        bubbles: true,
        composed: true,
      }));
      if (e.dataTransfer) {
        e.dataTransfer.setData('EDITOR_SPAWN_PREFAB', entry.id);
        e.dataTransfer.setData('application/x-editor-prefab', entry.id);
        e.dataTransfer.setData('text/plain', entry.id);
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
    });

    card.addEventListener('dragend', () => {
      card.style.cursor = 'grab';
      this.options.onDragEnd?.(entry.id);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-end', {
        detail: { prefabId: entry.id },
        bubbles: true,
        composed: true,
      }));
    });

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

    const scene = new THREE.Scene();
    const camera = createPreviewCamera(canvas);
    addStandardPreviewLights(scene);
    addPreviewGround(scene);

    const previewObject = buildRenderDataPreview(renderData);
    if (!previewObject) {
      this.renderThumbnail(canvas, entry);
      return;
    }
    previewObject.rotation.set(-0.18, 0.25, 0);
    scene.add(previewObject);

    if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) {
      this.renderThumbnail(canvas, entry);
      return;
    }

    const sharedRenderer = this.previewRenderer;
    if (!sharedRenderer) {
      this.renderThumbnail(canvas, entry);
      return;
    }

    sharedRenderer.render(scene, camera);

    try {
      const dataUrl = this.previewRendererCanvas?.toDataURL('image/png');
      if (dataUrl) {
        this.previewCache.set(cacheKey, dataUrl);
      }
    } catch (error) {
      // Ignore preview caching failures
    }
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
      if (!currentPreview) return;
      const dt = Math.max(0, Math.min(0.1, (timestamp - currentPreview.lastFrameTime) / 1000));
      currentPreview.lastFrameTime = timestamp;
      currentPreview.object.rotation.y += dt * 0.4;
      currentPreview.object.rotation.y %= Math.PI * 2;

      if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) return;
      const sharedRenderer = this.previewRenderer;
      if (!sharedRenderer) return;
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
    renderer.setPixelRatio(window.devicePixelRatio ?? 1);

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
    for (const handle of this.hoverAnimationHandles.values()) {
      cancelAnimationFrame(handle);
    }
    this.hoverAnimationHandles.clear();

    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer = null;
    }
    if (this.previewRendererCanvas && this.previewRendererCanvas.parentElement) {
      this.previewRendererCanvas.parentElement.removeChild(this.previewRendererCanvas);
      this.previewRendererCanvas = null;
    }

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
