// File: client/src/2-systems/render/cinematic/FlythroughOverlay.ts
//
// THE HUD FOR THE FLY-THROUGH
// ---------------------------
// Letterbox bars, the current shot, a progress bar, the shot list, live GPU
// numbers, and the key map. Built imperatively into `document.body` with inline
// styles, exactly like MainMenuRenderer — no stylesheet, no bundler plugin, no
// CSS class that could collide with a world stylesheet.
//
// PLUS THE ON-SCREEN CONTROL BAR
// ------------------------------
// Two tiers: a small main bar with the buttons a mobile player actually needs
// (birds, free camera, field size, day/night), and a debug submenu opened by
// the DEBUG button that holds everything else. Both tiers render from the
// shared `FLYTHROUGH_CONTROLS` table so the bar and the key map never drift.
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
// Pointer/touch listeners on the buttons are removed with the nodes in
// `dispose()`, and one root node is removed. Idempotent.

import { OGUI, OGUI_RADIUS, OGUI_SPACE } from '../ui/OGUITheme';
import { FLYTHROUGH_KEYMAP } from './FlythroughKeymap';
import {
  FLYTHROUGH_CONTROLS,
  FLYTHROUGH_FREE_CAMERA_CONTROLS,
  type FlythroughControlAction,
  type FlythroughControlButton,
  type FlythroughControlReadout,
  isSeparator,
} from './FlythroughControls';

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
  /** Live readout for button labels and toggle states. */
  readonly controls: FlythroughControlReadout;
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

/** Button ids that belong on the main bar — everything else lives in debug. */
const MAIN_BAR_IDS = new Set([
  'stage',
  'birds_down', 'birds_up',
  'islands_down', 'islands_up',
  'dwellers_down', 'dwellers',
  'trees_down', 'trees',
  'rocks_down', 'rocks',
  'field_down', 'field_up', 'field_reset',
  'free_camera',
  'day',
  'debug',
  'exit',
]);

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
  private readonly progressTrack: HTMLDivElement;

  /** On-screen control bar (main actions only). */
  private readonly controlBar: HTMLDivElement;
  /** Debug submenu panel — hidden until opened. */
  private readonly debugPanel: HTMLDivElement;
  /** Close / exit button. */
  private readonly closeBtn: HTMLButtonElement;

  private shotRows: HTMLDivElement[] = [];
  private textTimer = 0;
  private mounted = false;
  private barsVisible = true;
  private hudVisible = true;
  private debugOpen = false;
  private controlHandler: ((action: FlythroughControlAction) => void) | null = null;

  /** Rendered button nodes, keyed by control id, for label/toggle refresh. */
  private readonly buttonNodes = new Map<string, HTMLButtonElement>();
  private onWindowPointerUp: (() => void) | null = null;

  /** Free-camera pad, shown only while the free camera is active. */
  private readonly freeCamPad: HTMLDivElement;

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

    // Close / exit button in the top-right of the HUD.
    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.textContent = '✕ EXIT';
    this.closeBtn.title = 'Exit the demo';
    Object.assign(this.closeBtn.style, {
      marginLeft: OGUI_SPACE.md,
      background: 'transparent',
      color: OGUI.textWhite,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.sm,
      cursor: 'pointer',
      fontSize: '11px',
      fontWeight: '600',
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.md}`,
      lineHeight: '1',
    });
    this.closeBtn.addEventListener('click', () => {
      this.controlHandler?.({ kind: 'exit' });
    });
    titleBlock.appendChild(this.closeBtn);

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
    this.progressTrack = document.createElement('div');
    this.progressTrack.dataset.flythroughHud = 'panels';
    Object.assign(this.progressTrack.style, {
      height: '2px',
      width: '100%',
      maxWidth: '520px',
      background: OGUI.bgSunken,
      border: `1px solid ${OGUI.borderDim}`,
      overflow: 'hidden',
    });
    this.progressTrack.appendChild(this.progressFill);

    this.shotListEl = document.createElement('div');
    this.shotListEl.dataset.flythroughHud = 'panels';
    Object.assign(this.shotListEl.style, {
      marginTop: OGUI_SPACE.md,
      display: 'flex',
      flexWrap: 'wrap',
      gap: OGUI_SPACE.sm,
      fontSize: '10px',
      letterSpacing: '2px',
    });

    this.notesEl = document.createElement('div');
    this.notesEl.dataset.flythroughHud = 'panels';
    Object.assign(this.notesEl.style, {
      marginTop: OGUI_SPACE.sm,
      fontSize: '10px',
      lineHeight: '1.6',
      color: OGUI.textDim,
      maxWidth: '560px',
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.sm,
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.sm}`,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    });

    leftBlock.append(this.progressTrack, this.shotListEl, this.notesEl);

    this.hintEl = document.createElement('div');
    Object.assign(this.hintEl.style, {
      flex: '0 0 auto',
      textAlign: 'right',
      fontSize: '10px',
      lineHeight: '1.6',
      color: OGUI.textDim,
      whiteSpace: 'pre-wrap',
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.sm,
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.sm}`,
      maxWidth: '520px',
      overflowWrap: 'break-word',
    });

    bottomContent.append(leftBlock, this.hintEl);

    // ── Main control bar ─────────────────────────────────────────────
    this.controlBar = document.createElement('div');
    this.controlBar.dataset.flythroughControlBar = 'true';
    Object.assign(this.controlBar.style, {
      position: 'absolute',
      bottom: OGUI_SPACE.lg,
      left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: OGUI_SPACE.sm,
      pointerEvents: 'auto',
      zIndex: String(OGUI.zHUD + 1),
    });

    // ── Debug submenu ───────────────────────────────────────────────
    this.debugPanel = document.createElement('div');
    this.debugPanel.dataset.flythroughDebugPanel = 'true';
    Object.assign(this.debugPanel.style, {
      position: 'absolute',
      top: '50%',
      left: '50%',
      transform: 'translate(-50%, -50%)',
      display: 'none',
      flexDirection: 'column',
      gap: OGUI_SPACE.sm,
      background: 'rgba(10, 18, 34, 0.95)',
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.md,
      padding: OGUI_SPACE.md,
      pointerEvents: 'auto',
      zIndex: String(OGUI.zHUD + 2),
      minWidth: '260px',
      maxWidth: 'min(90vw, 520px)',
      maxHeight: '80vh',
      overflowY: 'auto',
    });

    // ── Free-camera pad ──────────────────────────────────────────────
    this.freeCamPad = document.createElement('div');
    this.freeCamPad.dataset.flythroughFreePad = 'true';
    Object.assign(this.freeCamPad.style, {
      position: 'absolute',
      bottom: OGUI_SPACE.lg,
      left: '0',
      right: '0',
      display: 'none',
      flexDirection: 'row',
      justifyContent: 'space-between',
      padding: `0 ${OGUI_SPACE.xl}`,
      gap: OGUI_SPACE.xl,
      pointerEvents: 'auto',
      zIndex: String(OGUI.zHUD + 1),
    });

    this.root.append(this.topBar, this.bottomBar, topContent, bottomContent, this.controlBar, this.debugPanel, this.freeCamPad);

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

    this.renderControlBar();
    this.renderDebugPanel();
    this.renderFreeCamPad();
  }

  /** Bind a callback that receives every button-bar action. */
  setControlHandler(handler: (action: FlythroughControlAction) => void): void {
    this.controlHandler = handler;
  }

  /** Toggle the keyboard-reference hint list. */
  toggleKeys(): boolean {
    const hidden = this.hintEl.style.display === 'none';
    this.hintEl.style.display = hidden ? 'block' : 'none';
    return hidden;
  }

  /** Open or close the debug submenu. */
  toggleDebug(): boolean {
    this.debugOpen = !this.debugOpen;
    this.debugPanel.style.display = this.debugOpen ? 'flex' : 'none';
    return this.debugOpen;
  }

  /**
   * Anchored to the top or the bottom edge.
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

  // ─── Control bar rendering ────────────────────────────────────────

  private renderControlBar(): void {
    this.controlBar.innerHTML = '';

    for (const entry of FLYTHROUGH_CONTROLS) {
      if (isSeparator(entry)) continue;
      if (!MAIN_BAR_IDS.has(entry.id)) continue;
      const btn = this.makeControlButton(entry);
      this.controlBar.appendChild(btn);
    }
  }

  private renderDebugPanel(): void {
    this.debugPanel.innerHTML = '';

    const title = document.createElement('div');
    title.textContent = 'DEBUG';
    Object.assign(title.style, {
      fontSize: '11px',
      letterSpacing: '2px',
      textTransform: 'uppercase',
      color: OGUI.textHead,
      marginBottom: OGUI_SPACE.xs,
      borderBottom: `1px solid ${OGUI.borderDim}`,
      paddingBottom: OGUI_SPACE.xs,
    });
    this.debugPanel.appendChild(title);

    for (const entry of FLYTHROUGH_CONTROLS) {
      if (isSeparator(entry)) continue;
      if (MAIN_BAR_IDS.has(entry.id)) continue;
      const btn = this.makeControlButton(entry);
      Object.assign(btn.style, {
        width: '100%',
        justifyContent: 'space-between',
        padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md}`,
      });
      this.debugPanel.appendChild(btn);
    }
  }

  private renderFreeCamPad(): void {
    this.freeCamPad.innerHTML = '';

    const movementPad = document.createElement('div');
    Object.assign(movementPad.style, {
      display: 'grid',
      gridTemplateColumns: '44px 44px 44px',
      gridTemplateRows: '44px 44px',
      gap: OGUI_SPACE.xs,
      pointerEvents: 'auto',
    });

    const rotationPad = document.createElement('div');
    Object.assign(rotationPad.style, {
      display: 'grid',
      gridTemplateColumns: '44px 44px',
      gridTemplateRows: '44px 44px',
      gap: OGUI_SPACE.xs,
      pointerEvents: 'auto',
    });

    const padLabel = (text: string): HTMLDivElement => {
      const el = document.createElement('div');
      el.textContent = text;
      Object.assign(el.style, {
        fontSize: '9px',
        color: OGUI.textDim,
        textAlign: 'center',
        marginBottom: OGUI_SPACE.xxs,
      });
      return el;
    };

    // Movement pad: up / down / left / right + sprint
    const up = this.makePadButton('⤒', 'MOVE UP', 'fc_up', () => this.controlHandler?.({ kind: 'freeMove', axis: 'up', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'up', held: false }));
    const down = this.makePadButton('⤓', 'MOVE DOWN', 'fc_down', () => this.controlHandler?.({ kind: 'freeMove', axis: 'down', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'down', held: false }));
    const left = this.makePadButton('◀', 'STRAFE LEFT', 'fc_left', () => this.controlHandler?.({ kind: 'freeMove', axis: 'left', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'left', held: false }));
    const right = this.makePadButton('▶', 'STRAFE RIGHT', 'fc_right', () => this.controlHandler?.({ kind: 'freeMove', axis: 'right', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'right', held: false }));
    const forward = this.makePadButton('▲', 'FORWARD', 'fc_forward', () => this.controlHandler?.({ kind: 'freeMove', axis: 'forward', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'forward', held: false }));
    const back = this.makePadButton('▼', 'BACK', 'fc_back', () => this.controlHandler?.({ kind: 'freeMove', axis: 'back', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'back', held: false }));

    movementPad.append(padLabel('MOVE'), up, left, forward, back, right, down, padLabel('SPRINT'));

    const sprint = this.makePadButton('SPRINT', 'SPRINT', 'fc_sprint', () => this.controlHandler?.({ kind: 'freeMove', axis: 'sprint', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'sprint', held: false }));
    movementPad.appendChild(sprint);
    const slow = this.makePadButton('SLOW', 'SLOWER', 'fc_slow', () => this.controlHandler?.({ kind: 'freeSpeed', direction: -1 }), () => {});
    const fast = this.makePadButton('FAST', 'FASTER', 'fc_fast', () => this.controlHandler?.({ kind: 'freeSpeed', direction: 1 }), () => {});
    movementPad.appendChild(slow);
    movementPad.appendChild(fast);

    // Rotation pad: turn left/right, look up/down — independent of movement
    const turnLeft = this.makePadButton('↺', 'TURN LEFT', 'fc_turn_left', () => this.controlHandler?.({ kind: 'freeMove', axis: 'left', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'left', held: false }));
    const turnRight = this.makePadButton('↻', 'TURN RIGHT', 'fc_turn_right', () => this.controlHandler?.({ kind: 'freeMove', axis: 'right', held: true }), () => this.controlHandler?.({ kind: 'freeMove', axis: 'right', held: false }));
    const lookUp = this.makePadButton('⤒', 'LOOK UP', 'fc_look_up', () => this.controlHandler?.({ kind: 'freelook', direction: -1 }), () => {});
    const lookDown = this.makePadButton('⤓', 'LOOK DOWN', 'fc_look_down', () => this.controlHandler?.({ kind: 'freelook', direction: 1 }), () => {});

    rotationPad.append(padLabel('TURN'), turnLeft, turnRight, padLabel('LOOK'), lookUp, lookDown);

    this.freeCamPad.append(movementPad, rotationPad);
  }

  private makeControlButton(entry: FlythroughControlButton): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = entry.id;
    btn.dataset.flythroughControl = entry.id;
    btn.textContent = entry.label;
    btn.title = entry.hint;

    Object.assign(btn.style, {
      background: 'rgba(10, 18, 34, 0.85)',
      color: OGUI.textPri,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.md,
      cursor: 'pointer',
      fontSize: '11px',
      fontWeight: '600',
      padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.md}`,
      minWidth: '44px',
      minHeight: '44px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      lineHeight: '1',
      whiteSpace: 'nowrap',
    });

    const press = (): void => {
      this.controlHandler?.(entry.action);
    };
    const release = (): void => {
      if (entry.action.kind === 'freeMove') {
        this.controlHandler?.({ kind: 'freeMove', axis: entry.action.axis, held: false });
      }
    };

    btn.addEventListener('click', press);
    // Touch: press activates, release anywhere deactivates held axes.
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      press();
      if (entry.action.kind === 'freeMove') {
        this.controlHandler?.({ kind: 'freeMove', axis: entry.action.axis, held: true });
      }
    });
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);

    this.buttonNodes.set(entry.id, btn);
    return btn;
  }

  private makePadButton(label: string, title: string, controlId: string | null, onPress: () => void, onRelease: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (controlId) {
      btn.id = controlId;
      btn.dataset.flythroughControl = controlId;
    }
    btn.textContent = label;
    btn.title = title;
    Object.assign(btn.style, {
      background: 'rgba(20, 34, 56, 0.9)',
      color: OGUI.textWhite,
      border: `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.md,
      cursor: 'pointer',
      fontSize: '13px',
      fontWeight: '700',
      lineHeight: '1',
    });
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      onPress();
    });
    btn.addEventListener('pointerup', onRelease);
    btn.addEventListener('pointercancel', onRelease);
    btn.addEventListener('pointerleave', onRelease);
    return btn;
  }

  mount(): void {
    if (this.mounted) return;
    document.body.appendChild(this.root);
    this.mounted = true;
    // Releasing the pointer anywhere — including after the finger has slid off
    // the pad — releases every held free-camera axis. A held flag with no way
    // to clear it is a camera that flies into the ground forever.
    this.onWindowPointerUp = (): void => {
      for (const axis of ['forward', 'back', 'left', 'right', 'up', 'down', 'sprint'] as const) {
        this.controlHandler?.({ kind: 'freeMove', axis, held: false });
      }
    };
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);
  }

  dispose(): void {
    if (!this.mounted) return;
    this.mounted = false;
    if (this.onWindowPointerUp) {
      window.removeEventListener('pointerup', this.onWindowPointerUp);
      window.removeEventListener('pointercancel', this.onWindowPointerUp);
    }
    this.root.remove();
    this.shotRows = [];
    this.shotListEl.innerHTML = '';
    this.buttonNodes.clear();
  }

  /** Toggle the cinematic bars only — the shot title and stats stay. */
  toggleLetterbox(): boolean {
    this.barsVisible = !this.barsVisible;
    const display = this.barsVisible ? '' : 'none';
    this.topBar.style.display = display;
    this.bottomBar.style.display = display;
    return this.barsVisible;
  }

  /** Toggle the whole overlay, for a clean screenshot key. */
  toggleHud(): boolean {
    this.hudVisible = !this.hudVisible;
    const panels = this.hudVisible ? 'flex' : 'none';
    this.topBar.style.display = panels;
    this.bottomBar.style.display = panels;
    this.hintEl.style.display = panels;
    this.statsEl.style.display = panels;
    this.shotListEl.style.display = panels;
    this.notesEl.style.display = panels;
    this.progressTrack.style.display = panels;
    // The control bar stays visible when the HUD is hidden — a phone has no
    // second key to bring it back.
    return this.hudVisible;
  }

  private applyBars(): void {
    const display = this.barsVisible ? 'block' : 'none';
    this.topBar.style.display = display;
    this.bottomBar.style.display = display;
  }

  update(state: FlythroughOverlayState, deltaSeconds: number): void {
    if (!this.mounted || !this.hudVisible) return;

    // Show / hide the free-camera pad.
    this.freeCamPad.style.display = state.controls.freeCamera ? 'grid' : 'none';
    // The control bar always stays visible so prop and field controls can be
    // clicked without leaving the free camera first.
    this.controlBar.style.display = 'flex';
    // When the free camera pad is showing, hide the debug panel too.
    if (state.controls.freeCamera) this.debugPanel.style.display = 'none';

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

    for (let index = 0; index < this.shotRows.length; index += 1) {
      const activeShot = index === state.shotIndex;
      const row = this.shotRows[index];
      row.style.color = activeShot ? OGUI.textWhite : OGUI.textDim;
      row.style.borderColor = activeShot ? OGUI.textSec : OGUI.borderDim;
      row.style.background = activeShot ? 'rgba(255, 255, 255, 0.08)' : 'transparent';
    }

    this.notesEl.textContent = state.notes.join('  ·  ');

    // Refresh button labels and toggle states from live readout.
    for (const entry of FLYTHROUGH_CONTROLS) {
      if (isSeparator(entry)) continue;
      const btn = this.buttonNodes.get(entry.id);
      if (!btn) continue;
      if (entry.labelFor) btn.textContent = entry.labelFor(state.controls);
      if (entry.toggleFor) {
        const on = entry.toggleFor(state.controls);
        btn.dataset.active = String(on);
        btn.style.background = on ? OGUI.warn : 'rgba(10, 18, 34, 0.85)';
        btn.style.color = on ? '#000000' : OGUI.textPri;
      }
    }
  }
}
