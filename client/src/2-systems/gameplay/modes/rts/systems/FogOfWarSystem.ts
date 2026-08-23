import type { IDisposable } from '../lifecycle';

export type FogCellState = 0 | 1 | 2;

export interface FogOfWarOptions {
  width?: number;
  height?: number;
  updateInterval?: number;
}

export class FogOfWarSystem implements IDisposable {
  private readonly width: number;
  private readonly height: number;
  private readonly cells: Uint8Array;
  private readonly updateInterval: number;
  private timer = 0;
  private readonly sightSources: Array<{ x: number; y: number; radius: number }> = [];
  private overlayCanvas: HTMLCanvasElement | null = null;
  private overlayCtx: CanvasRenderingContext2D | null = null;

  constructor(options: FogOfWarOptions = {}) {
    this.width = options.width ?? 128;
    this.height = options.height ?? 128;
    this.updateInterval = Math.max(0.05, options.updateInterval ?? 0.1);
    this.cells = new Uint8Array(this.width * this.height);
  }

  initialize(): void {
    this.cells.fill(0);
    this.sightSources.length = 0;
    this.ensureOverlay();
    this.renderOverlay();
  }

  update(dt: number): void {
    this.timer += dt;
    if (this.timer < this.updateInterval) return;
    this.timer = 0;
    this.rasterizeSightSources();
    this.renderOverlay();
  }

  addSightSource(x: number, y: number, radius: number): void {
    this.sightSources.push({ x, y, radius });
  }

  clearSightSources(): void {
    this.sightSources.length = 0;
  }

  private rasterizeSightSources(): void {
    this.cells.fill(0);
    for (const source of this.sightSources) {
      const minX = Math.max(0, Math.floor(source.x - source.radius));
      const maxX = Math.min(this.width - 1, Math.ceil(source.x + source.radius));
      const minY = Math.max(0, Math.floor(source.y - source.radius));
      const maxY = Math.min(this.height - 1, Math.ceil(source.y + source.radius));

      const radiusSq = source.radius * source.radius;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const dx = x + 0.5 - source.x;
          const dy = y + 0.5 - source.y;
          if (dx * dx + dy * dy <= radiusSq) {
            this.cells[y * this.width + x] = 1;
          }
        }
      }
    }
  }

  private ensureOverlay(): void {
    if (this.overlayCanvas && this.overlayCtx) {
      this.resizeOverlayToViewport();
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.id = 'rts-fog-overlay';
    Object.assign(canvas.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      zIndex: '1010',
    });
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.remove();
      return;
    }

    document.body.appendChild(canvas);
    this.overlayCanvas = canvas;
    this.overlayCtx = ctx;
    this.resizeOverlayToViewport();
  }

  private resizeOverlayToViewport(): void {
    if (!this.overlayCanvas) return;
    const width = Math.max(1, Math.floor(window.innerWidth));
    const height = Math.max(1, Math.floor(window.innerHeight));
    if (this.overlayCanvas.width !== width || this.overlayCanvas.height !== height) {
      this.overlayCanvas.width = width;
      this.overlayCanvas.height = height;
    }
  }

  private renderOverlay(): void {
    if (!this.overlayCanvas || !this.overlayCtx) return;
    this.resizeOverlayToViewport();

    const ctx = this.overlayCtx;
    const width = this.overlayCanvas.width;
    const height = this.overlayCanvas.height;
    const cellWidth = width / this.width;
    const cellHeight = height / this.height;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(0, 0, width, height);

    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.cells[y * this.width + x] !== 1) continue;
        ctx.clearRect(x * cellWidth, y * cellHeight, cellWidth + 1, cellHeight + 1);
      }
    }
  }

  getFogCells(): Uint8Array {
    return this.cells;
  }

  setCell(x: number, y: number, state: FogCellState): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    this.cells[y * this.width + x] = state;
  }

  dispose(): void {
    this.timer = 0;
    if (this.overlayCanvas) {
      this.overlayCanvas.remove();
      this.overlayCanvas = null;
      this.overlayCtx = null;
    }
  }
}
