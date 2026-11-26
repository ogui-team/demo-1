/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesHUD.ts
 * Headless-safe DOM HUD: stage label, lives, health, boss bar and overlays.
 * DOM only — no three.js. Every node is removed on dispose().
 */

export class CheetahmenNesHUD {
  private readonly root: HTMLDivElement;
  private readonly stageEl: HTMLDivElement;
  private readonly livesEl: HTMLDivElement;
  private readonly healthEl: HTMLDivElement;
  private readonly bossEl: HTMLDivElement;
  private readonly overlayEl: HTMLDivElement;
  private disposed = false;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'cheetahmen-nes-hud';
    this.root.style.position = 'fixed';
    this.root.style.top = '0';
    this.root.style.left = '0';
    this.root.style.width = '100%';
    this.root.style.padding = '6px 12px';
    this.root.style.fontFamily = 'monospace, sans-serif';
    this.root.style.fontSize = '14px';
    this.root.style.color = '#eee';
    this.root.style.background = 'rgba(0,0,0,0.55)';
    this.root.style.zIndex = '20010';
    this.root.style.pointerEvents = 'none';
    this.root.style.display = 'flex';
    this.root.style.gap = '18px';

    this.stageEl = this._div();
    this.livesEl = this._div();
    this.healthEl = this._div();
    this.bossEl = this._div();
    this.bossEl.style.display = 'none';
    this.overlayEl = this._div();
    this.overlayEl.style.position = 'fixed';
    this.overlayEl.style.inset = '0';
    this.overlayEl.style.display = 'none';
    this.overlayEl.style.placeItems = 'center';
    this.overlayEl.style.background = 'rgba(0,0,0,0.7)';
    this.overlayEl.style.color = '#fff';
    this.overlayEl.style.fontSize = '28px';
    this.overlayEl.style.zIndex = '20011';

    this.root.append(this.stageEl, this.livesEl, this.healthEl, this.bossEl);
    document.body.append(this.root, this.overlayEl);
  }

  private _div(): HTMLDivElement {
    const el = document.createElement('div');
    return el;
  }

  setStage(label: string): void {
    if (this.disposed) return;
    this.stageEl.textContent = label;
  }

  setLives(lives: number): void {
    if (this.disposed) return;
    this.livesEl.textContent = `LIVES ${lives}`;
  }

  setHealth(current: number, max: number): void {
    if (this.disposed) return;
    this.healthEl.textContent = `HP ${Math.max(0, current)}/${max}`;
  }

  setBoss(name: string, current: number, max: number): void {
    if (this.disposed) return;
    this.bossEl.style.display = 'block';
    this.bossEl.textContent = `BOSS ${name} ${Math.max(0, current)}/${max}`;
  }

  hideBoss(): void {
    if (this.disposed) return;
    this.bossEl.style.display = 'none';
  }

  showOverlay(text: string): void {
    if (this.disposed) return;
    this.overlayEl.textContent = text;
    this.overlayEl.style.display = 'grid';
  }

  hideOverlay(): void {
    if (this.disposed) return;
    this.overlayEl.style.display = 'none';
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.parentElement?.removeChild(this.root);
    this.overlayEl.parentElement?.removeChild(this.overlayEl);
  }
}