/**
 * client/src/games/minigames/cheetahmen/CheetahmenHUD.ts
 * DOM-based HUD for the Cheetahmen minigame.
 * Character chips top-left, stage/score/timer centre, boss UI bottom centre,
 * controls hint and death-screen overlays. DOM only — no three.js.
 */

import type { CharacterType } from './CheetahmenTypes';

type ChipRefs = {
  readonly el: HTMLDivElement;
  readonly keyEl: HTMLDivElement;
  readonly fillEl: HTMLDivElement;
  readonly valueEl: HTMLDivElement;
};

export class CheetahmenHUD {
  readonly CHARACTER_ORDER: CharacterType[] = ['aries', 'hercules', 'apollo'];
  readonly CHARACTER_COLOR: Record<CharacterType, string> = {
    aries: '#ff4444',
    hercules: '#44ff44',
    apollo: '#4444ff',
  };
  readonly CHARACTER_KEY: Record<CharacterType, string> = {
    aries: '1',
    hercules: '2',
    apollo: '3',
  };

  private readonly root: HTMLDivElement;
  private readonly characterContainer: HTMLDivElement;
  private readonly characterChips: Map<CharacterType, ChipRefs>;
  private readonly centerContainer: HTMLDivElement;
  private readonly stageEl: HTMLDivElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private readonly bossEl: HTMLDivElement;
  private readonly bossNameEl: HTMLDivElement;
  private readonly bossHpFillEl: HTMLDivElement;
  private readonly bossStaggerFillEl: HTMLDivElement;
  private readonly controlsEl: HTMLDivElement;
  private readonly deathEl: HTMLDivElement;
  private readonly deathTextEl: HTMLDivElement;
  private readonly styleEl: HTMLStyleElement;

  private disposed = false;

  constructor() {
    this.styleEl = document.createElement('style');
    this.styleEl.textContent = `
      .cheetahmen-hud-chip {
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        width: 96px;
        padding: 6px;
        color: #eee;
        font-family: monospace, sans-serif;
        font-size: 12px;
        text-align: center;
        border: 2px solid rgba(255,255,255,0.25);
        border-radius: 6px;
        background: rgba(0,0,0,0.35);
      }
      .cheetahmen-hud-chip-key {
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 1px;
        opacity: 0.8;
      }
      .cheetahmen-hud-bar {
        width: 100%;
        height: 8px;
        background: rgba(255,255,255,0.12);
        border-radius: 4px;
        overflow: hidden;
      }
      .cheetahmen-hud-bar-fill {
        height: 100%;
        width: 100%;
        transition: width 0.15s ease;
      }
      .cheetahmen-hud-chip-value {
        font-size: 13px;
        font-weight: bold;
      }
      .cheetahmen-hud-boss {
        display: none;
        position: fixed;
        left: 50%;
        bottom: 14px;
        transform: translateX(-50%);
        padding: 10px 16px;
        border: 2px solid #b00;
        border-radius: 8px;
        background: rgba(0,0,0,0.85);
        color: #eee;
        font-family: monospace, sans-serif;
        font-size: 15px;
        text-align: center;
        z-index: 20002;
        pointer-events: none;
      }
      .cheetahmen-hud-boss-name {
        font-weight: bold;
        font-size: 17px;
        margin-bottom: 6px;
        letter-spacing: 1px;
      }
      .cheetahmen-hud-boss-bar-row {
        display: flex;
        flex-direction: column;
        gap: 4px;
        align-items: center;
        width: 320px;
      }
      .cheetahmen-hud-boss-bar-label {
        font-size: 11px;
        opacity: 0.7;
        width: 100%;
        text-align: left;
      }
      .cheetahmen-hud-controls {
        display: none;
        position: fixed;
        left: 50%;
        bottom: 10px;
        transform: translateX(-50%);
        padding: 8px 14px;
        border: 1px solid rgba(255,255,255,0.35);
        border-radius: 6px;
        background: rgba(0,0,0,0.7);
        color: #eee;
        font-family: monospace, sans-serif;
        font-size: 13px;
        z-index: 20002;
        pointer-events: none;
        white-space: pre-line;
      }
      .cheetahmen-hud-death {
        display: none;
        position: fixed;
        inset: 0;
        background: #000;
        color: #ff0000;
        font-family: monospace, sans-serif;
        font-size: 32px;
        font-weight: bold;
        text-align: center;
        z-index: 20003;
        pointer-events: none;
      }
      .cheetahmen-hud-death-inner {
        position: relative;
        top: 50%;
        transform: translateY(-50%);
      }
      .cheetahmen-hud-death-hint {
        margin-top: 18px;
        font-size: 16px;
        font-weight: normal;
        opacity: 0.85;
        animation: cheetahmenHudBlink 1.2s steps(4, end) infinite;
      }
      .cheetahmen-hud-static {
        position: absolute;
        inset: 0;
        background: repeating-linear-gradient(
          0deg,
          #000 0,
          #000 1px,
          #330000 1px,
          #330000 2px
        );
        animation: cheetahmenHudStatic 0.06s steps(12, end) infinite;
        opacity: 0.55;
        mix-blend-mode: screen;
      }
      @keyframes cheetahmenHudBlink {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.35; }
      }
      @keyframes cheetahmenHudStatic {
        0% { background-position: 0 0; }
        100% { background-position: 0 200%; }
      }
    `;
    document.head.appendChild(this.styleEl);

    this.root = document.createElement('div');
    this.root.id = 'cheetahmen-hud';
    this.root.style.position = 'fixed';
    this.root.style.top = '0';
    this.root.style.left = '0';
    this.root.style.width = '100%';
    this.root.style.height = '60px';
    this.root.style.display = 'flex';
    this.root.style.alignItems = 'center';
    this.root.style.background = '#000';
    this.root.style.zIndex = '20000';
    this.root.style.pointerEvents = 'none';
    this.root.style.boxSizing = 'border-box';

    this.characterContainer = document.createElement('div');
    this.characterContainer.style.display = 'flex';
    this.characterContainer.style.gap = '10px';
    this.characterContainer.style.paddingLeft = '16px';
    this.characterContainer.style.flexShrink = '0';

    this.characterChips = new Map();
    for (const type of this.CHARACTER_ORDER) {
      const chip = document.createElement('div');
      chip.className = 'cheetahmen-hud-chip';
      chip.style.borderColor = this.CHARACTER_COLOR[type];

      const keyEl = document.createElement('div');
      keyEl.className = 'cheetahmen-hud-chip-key';
      keyEl.textContent = this.CHARACTER_KEY[type];
      chip.appendChild(keyEl);

      const bar = document.createElement('div');
      bar.className = 'cheetahmen-hud-bar';

      const fill = document.createElement('div');
      fill.className = 'cheetahmen-hud-bar-fill';
      fill.style.background = this.CHARACTER_COLOR[type];
      bar.appendChild(fill);

      const valueEl = document.createElement('div');
      valueEl.className = 'cheetahmen-hud-chip-value';
      valueEl.textContent = '--/--';

      chip.appendChild(bar);
      chip.appendChild(valueEl);

      this.characterContainer.appendChild(chip);
      this.characterChips.set(type, { el: chip, keyEl, fillEl: fill, valueEl });
    }

    this.centerContainer = document.createElement('div');
    this.centerContainer.style.display = 'flex';
    this.centerContainer.style.flexDirection = 'column';
    this.centerContainer.style.alignItems = 'center';
    this.centerContainer.style.color = '#eee';
    this.centerContainer.style.fontFamily = 'monospace, sans-serif';
    this.centerContainer.style.flex = '1';

    this.stageEl = document.createElement('div');
    this.stageEl.textContent = '--';
    this.stageEl.style.fontSize = '16px';
    this.stageEl.style.fontWeight = 'bold';

    this.scoreEl = document.createElement('div');
    this.scoreEl.textContent = 'SCORE: 0';
    this.scoreEl.style.fontSize = '16px';
    this.scoreEl.style.color = '#ff0';

    this.timerEl = document.createElement('div');
    this.timerEl.textContent = 'TIME: 0:00';
    this.timerEl.style.fontSize = '16px';
    this.timerEl.style.color = '#0ff';

    this.centerContainer.appendChild(this.stageEl);
    this.centerContainer.appendChild(this.scoreEl);
    this.centerContainer.appendChild(this.timerEl);

    this.root.appendChild(this.characterContainer);
    this.root.appendChild(this.centerContainer);

    this.bossEl = document.createElement('div');
    this.bossEl.className = 'cheetahmen-hud-boss';

    this.bossNameEl = document.createElement('div');
    this.bossNameEl.className = 'cheetahmen-hud-boss-name';

    const bossBarRow = document.createElement('div');
    bossBarRow.className = 'cheetahmen-hud-boss-bar-row';

    const hpLabel = document.createElement('div');
    hpLabel.className = 'cheetahmen-hud-boss-bar-label';
    hpLabel.textContent = 'HP';

    const hpBar = document.createElement('div');
    hpBar.className = 'cheetahmen-hud-bar';

    this.bossHpFillEl = document.createElement('div');
    this.bossHpFillEl.className = 'cheetahmen-hud-bar-fill';
    this.bossHpFillEl.style.background = '#ff4444';
    hpBar.appendChild(this.bossHpFillEl);

    const stagLabel = document.createElement('div');
    stagLabel.className = 'cheetahmen-hud-boss-bar-label';
    stagLabel.textContent = 'STAGGER';

    const stagBar = document.createElement('div');
    stagBar.className = 'cheetahmen-hud-bar';

    this.bossStaggerFillEl = document.createElement('div');
    this.bossStaggerFillEl.className = 'cheetahmen-hud-bar-fill';
    this.bossStaggerFillEl.style.background = '#ffff44';
    stagBar.appendChild(this.bossStaggerFillEl);

    bossBarRow.appendChild(hpLabel);
    bossBarRow.appendChild(hpBar);
    bossBarRow.appendChild(stagLabel);
    bossBarRow.appendChild(stagBar);

    this.bossEl.appendChild(this.bossNameEl);
    this.bossEl.appendChild(bossBarRow);

    this.controlsEl = document.createElement('div');
    this.controlsEl.className = 'cheetahmen-hud-controls';
    this.controlsEl.textContent = 'O CONTROLS: 1/2/3 SWITCH • A/D MOVE • SPACE JUMP • J/CLICK ATTACK • K SPECIAL • W/S FORWARD/BACK (PLATFORMER)';

    this.deathEl = document.createElement('div');
    this.deathEl.className = 'cheetahmen-hud-death';

    const deathInner = document.createElement('div');
    deathInner.className = 'cheetahmen-hud-death-inner';

    const staticLayer = document.createElement('div');
    staticLayer.className = 'cheetahmen-hud-static';

    const deathText = document.createElement('div');
    deathText.textContent = 'ALL CHEETAHMEN DEAD';
    this.deathTextEl = deathText;

    const deathHint = document.createElement('div');
    deathHint.className = 'cheetahmen-hud-death-hint';
    deathHint.textContent = 'PRESS ANY KEY';

    deathInner.appendChild(staticLayer);
    deathInner.appendChild(deathText);
    deathInner.appendChild(deathHint);
    this.deathEl.appendChild(deathInner);

    document.body.appendChild(this.root);
    document.body.appendChild(this.bossEl);
    document.body.appendChild(this.controlsEl);
    document.body.appendChild(this.deathEl);

    this.setAliveCharacters(this.CHARACTER_ORDER);
  }

  setStage(label: string): void {
    if (this.disposed) return;
    this.stageEl.textContent = label;
  }

  setTimer(seconds: number): void {
    if (this.disposed) return;
    seconds = Math.max(0, seconds);
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    this.timerEl.textContent = `TIME: ${m}:${String(s).padStart(2, '0')}`;
  }

  setScore(score: number): void {
    if (this.disposed) return;
    this.scoreEl.textContent = `SCORE: ${score}`;
  }

  setCharacterHealth(type: CharacterType, current: number, max: number): void {
    if (this.disposed) return;
    const chip = this.characterChips.get(type);
    if (!chip) return;
    const pct = max <= 0 ? 0 : Math.round((current / max) * 100);
    chip.fillEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    chip.valueEl.textContent = `${Math.max(0, current)}/${max}`;
  }

  setAliveCharacters(types: Iterable<CharacterType>): void {
    if (this.disposed) return;
    const alive = new Set(types);
    for (const [type, chip] of this.characterChips) {
      const live = alive.has(type);
      chip.el.style.opacity = live ? '1' : '0.35';
      chip.el.style.borderColor = live
        ? this.CHARACTER_COLOR[type]
        : 'rgba(255,255,255,0.12)';
    }
  }

  setBossUI(name: string, hp: number, maxHp: number, stagger: number, maxStagger: number): void {
    if (this.disposed) return;
    this.bossNameEl.textContent = name.toUpperCase();
    const hpPct = maxHp <= 0 ? 0 : Math.round((hp / maxHp) * 100);
    const stagPct = maxStagger <= 0 ? 0 : Math.round((stagger / maxStagger) * 100);
    this.bossHpFillEl.style.width = `${Math.max(0, Math.min(100, hpPct))}%`;
    this.bossStaggerFillEl.style.width = `${Math.max(0, Math.min(100, stagPct))}%`;
    this.bossEl.style.display = 'block';
  }

  hideBossUI(): void {
    if (this.disposed) return;
    this.bossEl.style.display = 'none';
  }

  setControlsHint(visible: boolean): void {
    if (this.disposed) return;
    if (visible) {
      this.controlsEl.textContent = 'O CONTROLS: 1/2/3 SWITCH • A/D MOVE • SPACE JUMP • J/CLICK ATTACK • K SPECIAL • W/S FORWARD/BACK (PLATFORMER)';
      this.controlsEl.style.fontSize = '';
    }
    this.controlsEl.style.display = visible ? 'block' : 'none';
  }

  /** Big, unmissable character-select prompt (the select state otherwise reads as "nothing responds"). */
  showSelectPrompt(): void {
    if (this.disposed) return;
    this.controlsEl.textContent = 'PRESS  1  ARIES   •   2  HERCULES   •   3  APOLLO   —   OR ANY KEY / CLICK TO START';
    this.controlsEl.style.fontSize = '20px';
    this.controlsEl.style.display = 'block';
  }

  showDeathScreen(): void {
    if (this.disposed) return;
    this.deathTextEl.textContent = 'ALL CHEETAHMEN DEAD';
    this.deathEl.style.display = 'flex';
  }

  /** End-of-stage message on the death-screen overlay (e.g. TIME UP). */
  showMessage(text: string): void {
    if (this.disposed) return;
    this.deathTextEl.textContent = text;
    this.deathEl.style.display = 'flex';
  }

  hideDeathScreen(): void {
    if (this.disposed) return;
    this.deathEl.style.display = 'none';
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.parentElement?.removeChild(this.root);
    this.bossEl.parentElement?.removeChild(this.bossEl);
    this.controlsEl.parentElement?.removeChild(this.controlsEl);
    this.deathEl.parentElement?.removeChild(this.deathEl);
    this.styleEl.parentElement?.removeChild(this.styleEl);
  }
}
