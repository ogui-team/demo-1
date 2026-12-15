/**
 * Calling post panel — change race / vocation / faction at the spawn post.
 *
 * A plain DOM overlay in the RaidPanel mould: built once, shown/hidden, no
 * per-frame work. It renders the contract profiles (one owner of labels and
 * blurbs) and forwards a `rp_vocation_switch` intent; the server enforces
 * post proximity and the switch cooldown, and answers with the updated
 * sheet, which the composition root adopts into the local profile so the
 * character screen shows the new calling immediately.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  FRONTIER_JOB_IDS,
  RACE_IDS,
  RACE_PROFILES,
  VOCATION_IDS,
  VOCATION_PROFILES,
  type FrontierJobId,
  type RaceId,
  type VocationId,
} from '@shared/contracts';

export interface VocationPanelCurrent {
  readonly raceId: string;
  readonly vocationId: string;
  readonly jobId: string;
}

export interface VocationPanelConfig {
  readonly getCurrent: () => VocationPanelCurrent;
  readonly onSwitch: (next: { raceId?: RaceId; vocationId?: VocationId; jobId?: FrontierJobId }) => void;
}

const JOB_LABELS: Record<FrontierJobId, string> = {
  neutral: 'Unsworn',
  hunter: 'Hunter',
  thief: 'Thief',
};

export class VocationPanel {
  private readonly root: HTMLDivElement;
  private readonly raceRow: HTMLDivElement;
  private readonly vocationRow: HTMLDivElement;
  private readonly jobRow: HTMLDivElement;
  private readonly blurb: HTMLDivElement;
  private disposed = false;

  constructor(
    private readonly config: VocationPanelConfig,
    host: HTMLElement | null = typeof document === 'undefined' ? null : document.body,
  ) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'left: 50%',
      'top: 50%',
      'transform: translate(-50%, -50%)',
      `z-index: ${OGUI.zDialog}`,
      `background: ${OGUI.bgPanel}`,
      'border: 1px solid rgba(200, 200, 200, 0.3)',
      'border-radius: 6px',
      'padding: 16px 20px',
      'display: none',
      'pointer-events: auto',
      `color: ${OGUI.textPri}`,
      'font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'min-width: 380px',
    ].join(';');

    const heading = document.createElement('div');
    heading.textContent = 'CALLING POST';
    heading.style.cssText = 'letter-spacing: 0.16em; margin-bottom: 10px; text-align: center;';
    this.root.appendChild(heading);

    this.raceRow = this.makeRow('RACE');
    this.vocationRow = this.makeRow('VOCATION');
    this.jobRow = this.makeRow('FACTION');
    this.blurb = document.createElement('div');
    this.blurb.style.cssText = 'color: #9d9683; min-height: 32px; margin-top: 8px;';
    this.root.appendChild(this.blurb);

    const closeRow = document.createElement('div');
    closeRow.style.cssText = 'display: flex; justify-content: center; margin-top: 10px;';
    const closeBtn = this.makeButton('Close');
    closeBtn.addEventListener('click', () => this.hide());
    closeRow.appendChild(closeBtn);
    this.root.appendChild(closeRow);

    host?.appendChild(this.root);
  }

  dispose(): void {
    this.disposed = true;
    this.root.remove();
  }

  show(): void {
    if (this.disposed) return;
    this.root.style.display = 'block';
    this.renderRows();
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  private makeRow(label: string): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom: 8px;';
    const head = document.createElement('div');
    head.textContent = label;
    head.style.cssText = `color: ${OGUI.textSec}; font-size: 10px; letter-spacing: 0.12em; margin-bottom: 4px;`;
    wrap.appendChild(head);
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; gap: 6px; flex-wrap: wrap;';
    wrap.appendChild(row);
    this.root.appendChild(wrap);
    return row;
  }

  private renderRows(): void {
    const current = this.config.getCurrent();
    this.raceRow.replaceChildren();
    for (const raceId of RACE_IDS) {
      const btn = this.makeButton(RACE_PROFILES[raceId].label);
      btn.title = RACE_PROFILES[raceId].blurb;
      if (raceId === current.raceId) btn.style.borderColor = '#e8b13a';
      btn.addEventListener('click', () => this.config.onSwitch({ raceId }));
      this.raceRow.appendChild(btn);
    }
    this.vocationRow.replaceChildren();
    for (const vocationId of VOCATION_IDS) {
      const btn = this.makeButton(VOCATION_PROFILES[vocationId].label);
      btn.title = VOCATION_PROFILES[vocationId].blurb;
      if (vocationId === current.vocationId) btn.style.borderColor = '#e8b13a';
      btn.addEventListener('click', () => this.config.onSwitch({ vocationId }));
      this.vocationRow.appendChild(btn);
    }
    this.jobRow.replaceChildren();
    for (const jobId of FRONTIER_JOB_IDS) {
      const btn = this.makeButton(JOB_LABELS[jobId]);
      if (jobId === current.jobId) btn.style.borderColor = '#e8b13a';
      btn.addEventListener('click', () => this.config.onSwitch({ jobId }));
      this.jobRow.appendChild(btn);
    }
    const vocation = VOCATION_PROFILES[current.vocationId as VocationId];
    this.blurb.textContent = vocation ? vocation.blurb : '';
  }

  private makeButton(label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'background: rgba(255,255,255,0.08); color: inherit; border: 1px solid rgba(200,200,200,0.25); border-radius: 3px; padding: 3px 10px; font-size: 11px; cursor: pointer;';
    return button;
  }
}
