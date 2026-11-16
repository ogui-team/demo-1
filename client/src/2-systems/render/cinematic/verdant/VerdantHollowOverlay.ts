// File: client/src/2-systems/render/cinematic/verdant/VerdantHollowOverlay.ts
//
// THE READOUT
// -----------
// A benchmark with no numbers on screen is a screensaver. This overlay is the
// instrument panel: population, frame time, GPU time, draw calls, triangles, and
// the one-word verdict that says which of the three limits the frame is actually
// hitting.
//
// WHY THE VERDICT EXISTS
// ----------------------
// `fps` is the `requestAnimationFrame` rate, pinned to vsync. A scene that could
// run at 200 fps presents at 30 and reports 30, and "30 fps" is therefore
// indistinguishable between GPU-bound, CPU-bound and vsync-bound. The verdict
// compares the GPU timer against the CPU frame time and says which one is the
// wall — the same reasoning the fly-through's HUD documents.
//
// BUILT IMPERATIVELY, LIKE THE REST OF THE MENU
// ---------------------------------------------
// Inline styles, no stylesheet, no CSS class that a world stylesheet can
// collide with. The HUD is hidden with the menu and removed on teardown.

import { OGUI, OGUI_RADIUS, OGUI_SPACE } from '../../ui/OGUITheme';
import {
  formatVerdantCount,
  type VerdantLoadConfig,
} from './VerdantHollowConfig';
import { VERDANT_KEYMAP } from './VerdantHollowKeymap';

export interface VerdantOverlayState {
  readonly loadLabel: string;
  readonly load: VerdantLoadConfig;
  readonly paused: boolean;
  readonly freeCamera: boolean;
  readonly firstPerson: boolean;
  readonly speedMetresPerSecond: number;
  readonly cameraPosition: { x: number; y: number; z: number };
  readonly fps: number;
  readonly frameMs: number;
  readonly updateMs: number;
  readonly renderMs: number;
  readonly gpuMs: number;
  readonly gpuCeilingFps: number;
  readonly gpuNote: string;
  readonly resolutionScale: number;
  readonly worstFrameMs: number;
  readonly lateFrames: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly instances: number;
  readonly verdict: string;
  readonly sweep: { running: boolean; progress: number; label: string; rung: number; rungs: number } | null;
  readonly notes: readonly string[];
}

/** Text refresh rate. Fast enough to feel live, slow enough to read. */
const TEXT_REFRESH_SECONDS = 0.12;

const KEY_ROWS = VERDANT_KEYMAP.flatMap((group) => group.bindings);

function el(tag: string, style: Partial<CSSStyleDeclaration>, text?: string): HTMLDivElement {
  const node = document.createElement('div');
  node.style.cssText = Object.entries(style)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${value}`)
    .join(';');
  if (text !== undefined) node.textContent = text;
  return node;
}

function panel(style: Partial<CSSStyleDeclaration>): HTMLDivElement {
  return el('div', {
    position: 'absolute',
    background: OGUI.bgPanel,
    border: `1px solid ${OGUI.borderDim}`,
    borderRadius: OGUI_RADIUS.none,
    padding: `${OGUI_SPACE.sm} ${OGUI_SPACE.md}`,
    color: OGUI.textPri,
    font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    letterSpacing: '0.04em',
    textShadow: '0 1px 2px rgba(0,0,0,0.85)',
    pointerEvents: 'none',
    ...style,
  });
}

function label(text: string): HTMLDivElement {
  return el('div', {
    color: OGUI.textHead,
    fontSize: '9px',
    letterSpacing: '0.16em',
    textTransform: 'uppercase',
    marginBottom: `${OGUI_SPACE.xs}`,
  }, text);
}

function row(): HTMLDivElement {
  return el('div', { display: 'flex', justifyContent: 'space-between', gap: OGUI_SPACE.lg, whiteSpace: 'nowrap' });
}

function valueNode(text: string): HTMLSpanElement {
  const node = document.createElement('span');
  node.style.color = OGUI.textPri;
  node.textContent = text;
  return node;
}

export class VerdantHollowOverlay {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly loadEl: HTMLDivElement;
  private readonly populationEl: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private readonly verdictEl: HTMLDivElement;
  private readonly keysEl: HTMLDivElement;
  private readonly sweepPanel: HTMLDivElement;
  private readonly sweepLabelEl: HTMLDivElement;
  private readonly sweepFillEl: HTMLDivElement;
  private readonly notesEl: HTMLDivElement;

  private mounted = false;
  private hudVisible = true;
  private textTimer = 0;

  constructor() {
    if (typeof document === 'undefined') {
      // A node-side construction (a test importing the system) must not throw.
      // The overlay is a no-op until `mount()` is called in a DOM.
      this.root = null as unknown as HTMLDivElement;
      this.titleEl = null as unknown as HTMLDivElement;
      this.loadEl = null as unknown as HTMLDivElement;
      this.populationEl = null as unknown as HTMLDivElement;
      this.statsEl = null as unknown as HTMLDivElement;
      this.verdictEl = null as unknown as HTMLDivElement;
      this.keysEl = null as unknown as HTMLDivElement;
      this.sweepPanel = null as unknown as HTMLDivElement;
      this.sweepLabelEl = null as unknown as HTMLDivElement;
      this.sweepFillEl = null as unknown as HTMLDivElement;
      this.notesEl = null as unknown as HTMLDivElement;
      return;
    }

    this.root = el('div', {
      position: 'fixed',
      inset: '0',
      zIndex: String(OGUI.zHUD),
      pointerEvents: 'none',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      color: OGUI.textPri,
    });

    const topLeft = panel({ top: OGUI_SPACE.lg, left: OGUI_SPACE.lg, minWidth: '330px' });
    this.titleEl = el('div', {
      color: OGUI.textWhite,
      fontSize: '15px',
      letterSpacing: '0.22em',
      textTransform: 'uppercase',
    }, 'VERDANT HOLLOW');
    const subtitle = el('div', {
      color: OGUI.textSec,
      fontSize: '9px',
      letterSpacing: '0.18em',
      textTransform: 'uppercase',
      marginBottom: OGUI_SPACE.sm,
    }, 'A graphical stress test · procedural old-growth forest');
    this.loadEl = el('div', { color: OGUI.hpFull, fontSize: '12px', marginBottom: OGUI_SPACE.xs }, 'Old growth');
    this.populationEl = el('div', { display: 'grid', gridTemplateColumns: 'auto auto', gap: `2px ${OGUI_SPACE.lg}`, color: OGUI.textSec });
    topLeft.append(this.titleEl, subtitle, this.loadEl, label('Population'), this.populationEl);

    const topRight = panel({ top: OGUI_SPACE.lg, right: OGUI_SPACE.lg, minWidth: '270px' });
    const statsHeading = label('Frame');
    this.statsEl = el('div', { display: 'grid', gridTemplateColumns: 'auto auto', gap: `2px ${OGUI_SPACE.lg}`, color: OGUI.textSec });
    this.verdictEl = el('div', {
      marginTop: OGUI_SPACE.sm,
      paddingTop: OGUI_SPACE.xs,
      borderTop: `1px solid ${OGUI.borderDim}`,
      color: OGUI.textWhite,
      fontSize: '12px',
      letterSpacing: '0.08em',
    }, 'measuring…');
    topRight.append(statsHeading, this.statsEl, this.verdictEl);

    const bottomLeft = panel({
      left: OGUI_SPACE.lg,
      bottom: OGUI_SPACE.lg,
      maxWidth: '380px',
      color: OGUI.textSec,
      fontSize: '10px',
    });
    this.keysEl = el('div', { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: `2px ${OGUI_SPACE.md}` });
    for (const row of KEY_ROWS) {
      this.keysEl.append(
        el('div', { color: OGUI.textHead, whiteSpace: 'nowrap' }, row.keys),
        el('div', { color: OGUI.textSec }, row.action),
      );
    }
    bottomLeft.append(label('Controls'), this.keysEl);

    this.sweepPanel = panel({
      left: '50%',
      bottom: OGUI_SPACE.xl,
      transform: 'translateX(-50%)',
      width: 'min(620px, 70vw)',
      display: 'none',
    });
    this.sweepLabelEl = el('div', { color: OGUI.textPri, fontSize: '10px', marginBottom: OGUI_SPACE.xs }, '');
    const track = el('div', {
      height: '6px',
      background: OGUI.bgSunken,
      border: `1px solid ${OGUI.borderDim}`,
      overflow: 'hidden',
    });
    this.sweepFillEl = el('div', {
      height: '100%',
      width: '0%',
      background: OGUI.hpFull,
      transition: 'width 120ms linear',
    });
    track.appendChild(this.sweepFillEl);
    this.sweepPanel.append(this.sweepLabelEl, track);

    this.notesEl = panel({
      left: '50%',
      bottom: `${OGUI_SPACE.xxl}`,
      transform: 'translateX(-50%)',
      color: OGUI.textSec,
      fontSize: '10px',
      display: 'none',
    });

    this.root.append(topLeft, topRight, bottomLeft, this.sweepPanel, this.notesEl);
  }

  mount(): void {
    if (this.mounted || typeof document === 'undefined') return;
    document.body.appendChild(this.root);
    this.mounted = true;
  }

  isMounted(): boolean {
    return this.mounted;
  }

  dispose(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.root.remove();
  }

  toggleHud(): boolean {
    this.hudVisible = !this.hudVisible;
    this.root.style.display = this.hudVisible ? '' : 'none';
    return this.hudVisible;
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  update(state: VerdantOverlayState, deltaSeconds: number): void {
    if (!this.mounted || !this.hudVisible) return;

    // The sweep bar follows every frame; text is throttled.
    if (state.sweep !== null) {
      this.sweepPanel.style.display = 'block';
      this.sweepLabelEl.textContent = state.sweep.running
        ? `BENCHMARK · ${state.sweep.label} · rung ${state.sweep.rung}/${state.sweep.rungs}`
        : `BENCHMARK COMPLETE · ${state.sweep.rungs} rungs`;
      this.sweepFillEl.style.width = `${Math.round(state.sweep.progress * 100)}%`;
    } else {
      this.sweepPanel.style.display = 'none';
    }

    this.textTimer += Math.max(0, Math.min(0.5, deltaSeconds));
    if (this.textTimer < TEXT_REFRESH_SECONDS) return;
    this.textTimer = 0;

    this.loadEl.textContent = `${state.loadLabel}${state.paused ? ' · PAUSED' : ''}${state.freeCamera ? ' · FREE CAMERA' : ''}${state.firstPerson ? ' · FIRST PERSON' : ''}`;
    this.populationEl.replaceChildren(
      this.popRow('Trees', state.load.trees),
      this.popRow('Leaf cards', state.load.leaves),
      this.popRow('Ferns', state.load.ferns),
      this.popRow('Mushrooms', state.load.mushrooms),
      this.popRow('Rocks', state.load.rocks),
      this.popRow('Flowers', state.load.flowers),
      this.popRow('Birds', state.load.birds),
      this.popRow('Insects', state.load.insects),
      this.popRow('Fireflies', state.load.fireflies),
      this.popRow('Light shafts', state.load.shafts),
      this.popRow('Falling leaves', state.load.fallingLeaves),
    );

    this.statsEl.replaceChildren(
      this.statRow('FPS', state.fps.toFixed(0)),
      this.statRow('Frame', `${state.frameMs.toFixed(2)} ms`),
      this.statRow('CPU', `${state.updateMs.toFixed(2)} ms`),
      this.statRow('Render', `${state.renderMs.toFixed(2)} ms`),
      this.statRow('GPU', state.gpuMs > 0 ? `${state.gpuMs.toFixed(2)} ms` : 'n/a'),
      this.statRow('GPU ceiling', state.gpuCeilingFps > 0 ? `${state.gpuCeilingFps.toFixed(0)} fps` : 'n/a'),
      this.statRow('Resolution', `${Math.round(state.resolutionScale * 100)}%`),
      this.statRow('Worst frame', state.worstFrameMs > 0 ? `${state.worstFrameMs.toFixed(1)} ms` : '—'),
      this.statRow('Late frames', state.lateFrames > 0 ? String(state.lateFrames) : '0'),
      this.statRow('Draw calls', String(state.drawCalls)),
      this.statRow('Triangles', formatVerdantCount(state.triangles)),
      this.statRow('Instances', formatVerdantCount(state.instances)),
      this.statRow('Walk', `${state.speedMetresPerSecond.toFixed(1)} m/s`),
      this.statRow('Position', `${state.cameraPosition.x.toFixed(0)}, ${state.cameraPosition.y.toFixed(1)}, ${state.cameraPosition.z.toFixed(0)}`),
    );

    this.verdictEl.textContent = state.gpuNote.length > 0
      ? `${state.verdict} · ${state.gpuNote}`
      : state.verdict;

    if (state.notes.length > 0) {
      this.notesEl.style.display = 'block';
      this.notesEl.textContent = state.notes.join(' · ');
    } else {
      this.notesEl.style.display = 'none';
    }
  }

  private popRow(name: string, value: number): HTMLDivElement {
    const node = row();
    node.append(
      el('span', { color: OGUI.textSec }, name),
      valueNode(formatVerdantCount(value)),
    );
    return node;
  }

  private statRow(name: string, value: string): HTMLDivElement {
    const node = row();
    node.append(
      el('span', { color: OGUI.textSec }, name),
      valueNode(value),
    );
    return node;
  }
}