/**
 * GridSpawnLibrary
 * 
 * Grid-based spawn library displaying prefabs as visual cards with thumbnails.
 * Supports drag-and-drop and click-to-spawn.
 */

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
  private readonly grid: HTMLDivElement;
  private entries: SpawnLibraryMetadata[] = [];
  private filteredEntries: SpawnLibraryMetadata[] = [];
  private readonly options: GridSpawnLibraryOptions;

  constructor(options: GridSpawnLibraryOptions) {
    this.options = options;
    this.entries = options.entries;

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
    this.searchInput.addEventListener('input', () => this.filterAndRender());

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

    this.root.append(this.searchInput, this.grid);
    this.filterAndRender();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  setEntries(entries: SpawnLibraryMetadata[]): void {
    this.entries = [...entries];
    this.filterAndRender();
  }

  private filterAndRender(): void {
    const query = this.searchInput.value.trim().toLowerCase();
    this.filteredEntries = this.entries.filter((entry) => {
      if (query.length === 0) return true;
      return [entry.label, entry.id, entry.category, entry.description ?? '']
        .some((value) => value.toLowerCase().includes(query));
    });

    this.grid.replaceChildren();

    if (this.filteredEntries.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No prefabs match the filter.';
      empty.style.cssText = 'grid-column:1/-1;padding:20px;text-align:center;color:var(--suite-fg-2);font-size:12px;';
      this.grid.appendChild(empty);
      return;
    }

    for (const entry of this.filteredEntries) {
      this.grid.appendChild(this.createCard(entry));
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
    });

    card.addEventListener('mouseleave', () => {
      card.style.background = 'var(--suite-bg-0)';
      card.style.borderColor = 'var(--suite-border)';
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

    // Render 3D thumbnail
    this.renderThumbnail(canvas, entry);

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
    });

    card.append(thumbnailContainer, label, category);
    return card;
  }

  private renderThumbnail(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Clear canvas
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(0, 0, 100, 100);

    // Parse accent color
    const accentColor = entry.accentColor ? entry.accentColor : '#4488ff';

    // Draw based on entry type
    const label = entry.label.toLowerCase();
    const glyph = entry.glyph?.toLowerCase() ?? '';

    if (label.includes('wall') || label.includes('castle') || glyph.includes('🧱')) {
      this.drawWall(ctx, accentColor);
    } else if (label.includes('spawn') || label.includes('point') || glyph.includes('🗝️')) {
      this.drawSphere(ctx, accentColor);
    } else if (label.includes('enemy') || label.includes('zombie') || glyph.includes('🎃')) {
      this.drawCone(ctx, accentColor);
    } else if (label.includes('weapon') || label.includes('pistol') || label.includes('gun') || label.includes('rifle') || label.includes('fireball') || glyph.includes('⚔️')) {
      this.drawWeapon(ctx, accentColor);
    } else if (label.includes('health') || label.includes('medkit') || glyph.includes('❤️')) {
      this.drawCube(ctx, accentColor);
    } else if (label.includes('ammo') || label.includes('pickup')) {
      this.drawCylinder(ctx, accentColor);
    } else if (label.includes('door') || label.includes('gate')) {
      this.drawDoor(ctx, accentColor);
    } else if (label.includes('floor') || label.includes('platform')) {
      this.drawPlatform(ctx, accentColor);
    } else {
      this.drawOctahedron(ctx, accentColor);
    }

    // Add subtle lighting effect
    const gradient = ctx.createLinearGradient(0, 0, 100, 100);
    gradient.addColorStop(0, 'rgba(255,255,255,0.1)');
    gradient.addColorStop(1, 'rgba(0,0,0,0.2)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 100, 100);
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
    this.root.remove();
  }
}
