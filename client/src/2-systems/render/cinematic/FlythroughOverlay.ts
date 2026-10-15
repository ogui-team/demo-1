// File: client/src/2-systems/render/cinematic/FlythroughOverlay.ts
//
// THE HUD FOR THE FLY-THROUGH
// ---------------------------
// Letterbox bars, the current shot, a progress bar, the shot list, live GPU
// numbers, and the key map. Built imperatively into `document.body` with inline
// styles, exactly like MainMenuRenderer — no stylesheet, no bundler plugin, no
// CSS class that could collide with a world stylesheet.
//
// WHY THE GPU NUMBERS ARE THE POINT
// ---------------------------------
// A tech-demo reel is a claim about the renderer, and a claim needs numbers.
// Draw calls, triangles, frame time and FPS are the ones that actually move
// between GPUs, so they are the ones on screen. Everything else here is in
// service of framing that shot.
//
// THROTTLING
// ----------
// `update()` may be called every frame; the text is only rewritten a few times
// a second. Writing `textContent` on six nodes at 144 Hz is real main-thread
// time and, worse, makes the numbers unreadable — they flicker too fast to read.
// The progress bar is exempt: it is a transform on a compositor-friendly
// property, so it can follow the shot exactly.
//
// ZERO LEAK
// ---------
// No listeners of its own (the camera system owns the keys) and one root node
// removed by `dispose()`. Idempotent.

import { OGUI, OGUI_RADIUS, OGUI_SPACE } from '../ui/OGUITheme';
import { FLYTHROUGH_KEYMAP } from './FlythroughKeymap';

/** Everything the overlay draws, pushed once per frame from the camera system. */
export interface FlythroughOverlayState {
  readonly shotIndex: number;
  readonly shotCount: number;
  /** Every shot's title, so the list can be built and labelled once. */
  readonly shotTitles: readonly string[];
  readonly shotTitle: string;
  readonly shotSubtitle: string;
  /** 0..1 through the current shot. */
  readonly progress: number;
  readonly elapsedSeconds: number;
  readonly paused: boolean;
  /** True while a benchmark holds the camera still so every rung sees one view. */
  readonly cameraHeld: boolean;
  readonly looping: boolean;
  readonly speedMultiplier: number;
  readonly speedMetresPerSecond: number;
  readonly fovDegrees: number;
  readonly stageLabel: string;
  readonly cameraPosition: { x: number; y: number; z: number };
  readonly triangleCount: number;
  readonly drawCallCount: number;
  readonly fps: number;
  readonly frameMs: number;
  readonly updateMs: number;
  readonly renderMs: number;
  /** GPU milliseconds per frame, or -1 when the timer is unavailable. */
  readonly gpuMs: number;
  /** Frames per second the GPU cost implies, ignoring vsync. -1 when unknown. */
  readonly gpuCeilingFps: number;
  /** Why GPU timing is unavailable. Empty when it works. */
  readonly gpuNote: string;
  /**
   * One word naming what is actually limiting the frame rate.
   *
   * The reason this readout exists: `fps` alone cannot tell GPU-bound from
   * CPU-bound from vsync-bound, and all three report the same number.
   */
  readonly verdict: string;
  /** Benchmark state, or null when the sweep is not running. */
  readonly sweep: { progress: number; label: string; rung: number; rungs: number } | null;
  /** Free-form diagnostics, e.g. a note about the terrain clamp or the origin. */
  readonly notes: readonly string[];
}

/**
 * Footer contents, derived from {@link FLYTHROUGH_KEYMAP}.
 *
 * The groups, and the omission of the engine's own keys, are both decisions
 * rather than accidents: the footer has to stay legible at a glance during a
 * flight, and a table of five keys the user cannot press during the demo would
 * spend that space on something they cannot act on. The full reference, engine
 * keys included, lives in the main menu's controls panel.
 */
const KEYMAP_GROUPS = FLYTHROUGH_KEYMAP;

/** Text refresh rate. Fast enough to feel live, slow enough to read. */
const TEXT_REFRESH_SECONDS = 0.12;

function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export class FlythroughOverlay {
  private readonly root: HTMLDivElement;
  private readonly topBar: HTMLDivElement;
  private readonly bottomBar: HTMLDivElement;

  private readonly stageEl: HTMLDivElement;
  private readonly shotTitleEl: HTMLDivElement;
  private readonly shotSubtitleEl: HTMLDivElement;
  private readonly progressFill: HTMLDivElement;
  private readonly shotListEl: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private readonly notesEl: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;

  private shotRows: HTMLDivElement[] = [];
  private textTimer = 0;
  private mounted = false;
  private barsVisible = true;
  private hudVisible = true;
  private keysVisible = true;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'flythrough-overlay';
    Object.assign(this.root.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      zIndex: String(OGUI.zHUD),
      fontFamily: OGUI.font,
      color: OGUI.textPri,
      userSelect: 'none',
      overflow: 'hidden',
    });

    this.topBar = document.createElement('div');
    this.bottomBar = document.createElement('div');
    this.applyLetterbox(this.topBar, true);
    this.applyLetterbox(this.bottomBar, false);

    const topContent = document.createElement('div');
    Object.assign(topContent.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '100%',
      padding: `${OGUI_SPACE.xl} ${OGUI_SPACE.xl} ${OGUI_SPACE.md} ${OGUI_SPACE.xl}`,
      boxSizing: 'border-box',
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: OGUI_SPACE.xl,
    });

    const titleBlock = document.createElement('div');
    this.stageEl = document.createElement('div');
    Object.assign(this.stageEl.style, {
      fontSize: '10px',
      letterSpacing: '4px',
      color: OGUI.textHead,
      textTransform: 'uppercase',
      marginBottom: OGUI_SPACE.xs,
    });
    this.shotTitleEl = document.createElement('div');
    Object.assign(this.shotTitleEl.style, {
      fontSize: '26px',
      fontWeight: '700',
      letterSpacing: '6px',
      color: OGUI.textWhite,
      textTransform: 'uppercase',
    });
    this.shotSubtitleEl = document.createElement('div');
    Object.assign(this.shotSubtitleEl.style, {
      fontSize: '11px',
      letterSpacing: '1px',
      color: OGUI.textSec,
      marginTop: OGUI_SPACE.xs,
    });
    titleBlock.append(this.stageEl, this.shotTitleEl, this.shotSubtitleEl);

    const statsBlock = document.createElement('div');
    Object.assign(statsBlock.style, {
      textAlign: 'right',
      fontSize: '11px',
      lineHeight: '1.7',
      color: OGUI.textSec,
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.sm,
      padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md}`,
      minWidth: '230px',
    });
    this.statsEl = document.createElement('div');
    statsBlock.appendChild(this.statsEl);

    topContent.append(titleBlock, statsBlock);
    // The HUD toggle hides these two panels — the readings — and NOT the
    // letterbox bars or the control bar. A phone has no second key to bring the
    // bar back, so the button that hides the HUD must survive it.
    topContent.setAttribute('data-flythrough-hud', 'panels');

    const bottomContent = document.createElement('div');
    Object.assign(bottomContent.style, {
      position: 'absolute',
      bottom: '0',
      left: '0',
      width: '100%',
      padding: `${OGUI_SPACE.md} ${OGUI_SPACE.xl} ${OGUI_SPACE.xl} ${OGUI_SPACE.xl}`,
      boxSizing: 'border-box',
      display: 'flex',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: OGUI_SPACE.xl,
    });

    const leftBlock = document.createElement('div');
    leftBlock.style.flex = '1 1 auto';
    leftBlock.style.minWidth = '0';

    this.progressFill = document.createElement('div');
    Object.assign(this.progressFill.style, {
      height: '100%',
      width: '0%',
      background: OGUI.textWhite,
      transition: 'none',
    });
    const progressTrack = document.createElement('div');
    Object.assign(progressTrack.style, {
      height: '2px',
      width: '100%',
      maxWidth: '520px',
      background: OGUI.bgSunken,
      border: `1px solid ${OGUI.borderDim}`,
      overflow: 'hidden',
    });
    progressTrack.appendChild(this.progressFill);

    this.shotListEl = document.createElement('div');
    Object.assign(this.shotListEl.style, {
      marginTop: OGUI_SPACE.md,
      display: 'flex',
      flexWrap: 'wrap',
      gap: OGUI_SPACE.sm,
      fontSize: '10px',
      letterSpacing: '2px',
    });

    this.notesEl = document.createElement('div');
    Object.assign(this.notesEl.style, {
      marginTop: OGUI_SPACE.sm,
      fontSize: '10px',
      lineHeight: '1.6',
      color: OGUI.textDim,
      maxWidth: '560px',
    });

    leftBlock.append(progressTrack, this.shotListEl, this.notesEl);

    this.hintEl = document.createElement('div');
    Object.assign(this.hintEl.style, {
      flex: '0 0 auto',
      textAlign: 'right',
      fontSize: '10px',
      lineHeight: '1.7',
      color: OGUI.textDim,
      whiteSpace: 'nowrap',
    });

    bottomContent.append(leftBlock, this.hintEl);
    bottomContent.setAttribute('data-flythrough-hud', 'panels');

    this.root.append(this.topBar, this.bottomBar, topContent, bottomContent);

    for (const group of KEYMAP_GROUPS) {
      const heading = document.createElement('div');
      heading.textContent = group.heading;
      heading.style.color = OGUI.textVer;
      heading.style.letterSpacing = '2px';
      heading.style.marginTop = OGUI_SPACE.xs;
      this.hintEl.appendChild(heading);
      for (const binding of group.bindings) {
        const row = document.createElement('div');
        row.textContent = `${binding.keys}  ${binding.action}`;
        this.hintEl.appendChild(row);
      }
    }
  }

  /**
   * Anchored to the top or the bottom edge.
   *
   * A boolean rather than a CSS property name: a computed key in an object
   * literal widens the literal to an index signature, which is exactly the kind
   * of thing that type-checks differently than it reads.
   */
  private applyLetterbox(element: HTMLDivElement, atTop: boolean): void {
    const style = element.style;
    style.position = 'absolute';
    style.left = '0';
    style.width = '100%';
    style.height = '9.5vh';
    style.background = '#000000';
    if (atTop) {
      style.top = '0';
      style.bottom = 'auto';
    } else {
      style.bottom = '0';
      style.top = 'auto';
    }
  }

  mount(): void {
    if (this.mounted) return;
    document.body.appendChild(this.root);
    this.mounted = true;
  }

  dispose(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.root.remove();
    this.shotRows = [];
    this.shotListEl.innerHTML = '';
  }

  /** Toggle the cinematic bars only — the shot title and stats stay. */
  toggleLetterbox(): boolean {
    this.barsVisible = !this.barsVisible;
    this.applyBars();
    return this.barsVisible;
  }

  /**
   * Toggle the keyboard reference (the footer's key list) and nothing else.
   *
   * The KEYS button is not a second HUD toggle: the keymap is one panel of the
   * HUD, and a control that hid the readings too would make two buttons that
   * differ only in how much they hide — the HUD button would be the bigger
   * hammer and the KEYS button would read as broken. It lives in the footer's
   * hint block, so that block is the whole scope.
   */
  toggleKeys(): boolean {
    this.keysVisible = !this.keysVisible;
    this.hintEl.style.display = this.keysVisible ? 'block' : 'none';
    return this.keysVisible;
  }

  /**
   * Toggle the READINGS only, for a clean screenshot key.
   *
   * The letterbox bars and the control bar are deliberately NOT hidden: the
   * bars are the framing, and a phone has no second key to bring the bar back
   * — a HUD toggle that takes the controls with it strands a touch user with
   * no way to leave the demo except closing the tab. The two panels are marked
   * `data-flythrough-hud="panels"`.
   */
  toggleHud(): boolean {
    this.hudVisible = !this.hudVisible;
    const display = this.hudVisible ? 'flex' : 'none';
    for (const panel of this.root.querySelectorAll<HTMLElement>('[data-flythrough-hud="panels"]')) {
      panel.style.display = display;
    }
    return this.hudVisible;
  }

  /**
   * The overlay's root, so the control bar can be mounted as a child.
   *
   * A child rather than a sibling: the bar must live inside the overlay's
   * stacking context and leave with it. The camera system owns the bar (it
   * dispatches the actions); the overlay only offers the host.
   */
  get interactionRoot(): HTMLElement {
    return this.root;
  }

  private applyBars(): void {
    const display = this.barsVisible ? 'block' : 'none';
    this.topBar.style.display = display;
    this.bottomBar.style.display = display;
  }

  update(state: FlythroughOverlayState, deltaSeconds: number): void {
    if (!this.mounted || !this.hudVisible) return;

    // The bar follows the shot exactly; it is a width change on a node that is
    // already composited, so there is no reason to throttle it.
    const percent = Math.max(0, Math.min(1, state.progress)) * 100;
    this.progressFill.style.width = `${percent.toFixed(2)}%`;
    this.progressFill.style.background = state.paused ? OGUI.warn : OGUI.textWhite;

    this.textTimer += deltaSeconds;
    if (this.textTimer < TEXT_REFRESH_SECONDS) return;
    this.textTimer = 0;

    const flags: string[] = [];
    if (state.paused) flags.push('PAUSED');
    // A held camera is the same fact as paused, seen from the shot's side, and the
    // shot label is where a user looks to ask "why is nothing moving".
    if (state.cameraHeld) flags.push('CAMERA HELD');
    if (!state.looping) flags.push('ONCE');
    if (Math.abs(state.speedMultiplier - 1) > 1e-6) flags.push(`×${state.speedMultiplier.toFixed(2)}`);

    this.stageEl.textContent = `${state.stageLabel}  ·  SHOT ${state.shotIndex + 1}/${state.shotCount}${flags.length > 0 ? `  ·  ${flags.join('  ')}` : ''}`;
    this.shotTitleEl.textContent = state.shotTitle;
    this.shotSubtitleEl.textContent = state.shotSubtitle;

    const pos = state.cameraPosition;
    const budgetMs = 1000 / 60;
    this.statsEl.textContent = [
      `${state.fps.toFixed(0)} fps    frame ${state.frameMs.toFixed(2)} ms`,
      // The load-bearing line. Everything else on this screen describes what the
      // CPU did; this describes what the GPU did, which until recently was
      // unmeasured anywhere in the engine.
      state.gpuMs > 0
        ? `GPU ${state.gpuMs.toFixed(2)} ms    ceiling ${state.gpuCeilingFps.toFixed(0)} fps`
        : `GPU n/a — ${state.gpuNote || 'no reading yet'}`,
      `${state.verdict} (60 fps budget ${budgetMs.toFixed(1)} ms)`,
      `cpu update ${state.updateMs.toFixed(2)} ms    submit ${state.renderMs.toFixed(2)} ms`,
      `draws ${formatCount(state.drawCallCount)}    tris ${formatCount(state.triangleCount)} (all passes)`,
      `${state.speedMetresPerSecond.toFixed(1)} m/s    fov ${state.fovDegrees.toFixed(1)}°`,
      `xyz ${pos.x.toFixed(0)} / ${pos.y.toFixed(0)} / ${pos.z.toFixed(0)}    t ${state.elapsedSeconds.toFixed(1)}s`,
      state.sweep === null ? '' : `BENCHMARK ${state.sweep.label}  rung ${state.sweep.rung + 1}/${state.sweep.rungs}`,
    ].filter((line) => line !== '')
      .join('\n');
    this.statsEl.style.whiteSpace = 'pre';

    if (this.shotRows.length !== state.shotCount) {
      this.shotRows = [];
      this.shotListEl.innerHTML = '';
      for (let index = 0; index < state.shotCount; index += 1) {
        const row = document.createElement('div');
        const title = state.shotTitles[index] ?? `${index + 1}`;
        row.textContent = `${index + 1}. ${title}`;
        Object.assign(row.style, {
          padding: `${OGUI_SPACE.xxs} ${OGUI_SPACE.sm}`,
          border: `1px solid ${OGUI.borderDim}`,
          borderRadius: OGUI_RADIUS.sm,
          color: OGUI.textDim,
        });
        this.shotListEl.appendChild(row);
        this.shotRows.push(row);
      }
    }

    // Highlight the live shot every refresh — cheap, and it is the only way to
    // read where you are in the reel while the letters are racing past.
    for (let index = 0; index < this.shotRows.length; index += 1) {
      const activeShot = index === state.shotIndex;
      const row = this.shotRows[index];
      row.style.color = activeShot ? OGUI.textWhite : OGUI.textDim;
      row.style.borderColor = activeShot ? OGUI.textSec : OGUI.borderDim;
      row.style.background = activeShot ? 'rgba(255, 255, 255, 0.08)' : 'transparent';
    }

    this.notesEl.textContent = state.notes.join('  ·  ');
  }
}