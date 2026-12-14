/**
 * RunSummaryHUD — the dungeon-clear scoreboard modal (G3-T2).
 *
 * Event-driven (one render per clear, no per-frame work): the server
 * broadcasts DUNGEON_RUN_SUMMARY once; this panel renders it, auto-hides
 * after 15 s, and offers Continue (stay in the instance) / Exit to Gate
 * (return-portal command through the director's port).
 */

import type { DungeonRunSummaryEvent } from '@shared/contracts';

export interface RunSummaryHudPorts {
  /** Send the return-portal command for a dungeon id (director resolves the portal). */
  onExitToGate: (dungeonId: string) => void;
}

const STYLE = {
  root: [
    'position:fixed', 'left:50%', 'top:50%', 'transform:translate(-50%,-50%)',
    'padding:22px 30px', 'background:rgba(14,13,11,0.94)',
    'border:1px solid #8a6a32', 'border-radius:0', 'color:#efe4c8',
    'z-index:7980', 'font-family:Georgia,serif', 'min-width:340px',
    'pointer-events:auto',
  ].join(';'),
  title: 'font-size:15px;letter-spacing:3px;color:#8d8570;text-align:center;',
  rank: 'font-size:54px;text-align:center;color:#f7d15c;line-height:1.1;',
  time: 'font-size:20px;text-align:center;font-variant-numeric:tabular-nums;',
  record: 'font-size:13px;text-align:center;color:#9ed6ab;margin-top:4px;',
  table: 'width:100%;margin-top:14px;border-collapse:collapse;font-size:13px;',
  row: 'border-top:1px solid rgba(138,106,50,0.4);',
  cell: 'padding:5px 6px;text-align:right;font-variant-numeric:tabular-nums;',
  cellName: 'padding:5px 6px;text-align:left;',
  mvp: 'color:#f2d06b;',
  footer: 'display:flex;gap:10px;justify-content:center;margin-top:16px;',
  button: [
    'background:rgba(44,38,24,0.9)', 'border:1px solid #8a6a32', 'color:#efe4c8',
    'font-family:Georgia,serif', 'font-size:14px', 'padding:8px 18px', 'cursor:pointer',
  ].join(';'),
} as const;

const AUTO_HIDE_MS = 15_000;

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class RunSummaryHUD {
  private root: HTMLDivElement | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private currentDungeonId = '';

  constructor(private readonly ports: RunSummaryHudPorts) {}

  show(summary: DungeonRunSummaryEvent): void {
    if (typeof document === 'undefined') return;
    this.hide();
    this.currentDungeonId = summary.dungeonId;

    const root = document.createElement('div');
    root.style.cssText = STYLE.root;

    const title = document.createElement('div');
    title.style.cssText = STYLE.title;
    title.textContent = summary.modifier === 'NORMAL' ? 'DUNGEON CLEARED' : `DUNGEON CLEARED — ${summary.modifier.replace('_', ' ')}`;
    root.appendChild(title);

    const rank = document.createElement('div');
    rank.style.cssText = STYLE.rank;
    rank.textContent = summary.rank;
    root.appendChild(rank);

    const time = document.createElement('div');
    time.style.cssText = STYLE.time;
    time.textContent = formatTime(summary.clearTimeMs);
    root.appendChild(time);

    if (summary.isServerRecord) {
      const record = document.createElement('div');
      record.style.cssText = STYLE.record;
      record.textContent = summary.previousBestMs !== null
        ? `New Server Record! (was ${formatTime(summary.previousBestMs)})`
        : 'New Server Record!';
      root.appendChild(record);
    } else if (summary.goldBonus > 0) {
      const bonus = document.createElement('div');
      bonus.style.cssText = STYLE.record;
      bonus.textContent = `+${summary.goldBonus} gold bonus`;
      root.appendChild(bonus);
    }

    const table = document.createElement('table');
    table.style.cssText = STYLE.table;
    const head = document.createElement('tr');
    for (const label of ['Player', 'Kills', 'Damage', 'Taken', 'Revives', 'Deaths']) {
      const th = document.createElement('th');
      th.style.cssText = STYLE.cellName;
      th.textContent = label;
      head.appendChild(th);
    }
    table.appendChild(head);
    for (const p of summary.players) {
      const tr = document.createElement('tr');
      tr.style.cssText = STYLE.row;
      const name = document.createElement('td');
      name.style.cssText = `${STYLE.cellName}${p.mvp ? STYLE.mvp : ''}`;
      name.textContent = p.mvp ? `★ ${p.name}` : p.name;
      tr.appendChild(name);
      for (const value of [p.kills, p.damageDealt, p.damageTaken, p.revives, p.deaths]) {
        const td = document.createElement('td');
        td.style.cssText = STYLE.cell;
        td.textContent = String(value);
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    root.appendChild(table);

    const footer = document.createElement('div');
    footer.style.cssText = STYLE.footer;
    const continueBtn = document.createElement('button');
    continueBtn.style.cssText = STYLE.button;
    continueBtn.textContent = 'Continue';
    continueBtn.addEventListener('click', () => this.hide());
    const exitBtn = document.createElement('button');
    exitBtn.style.cssText = STYLE.button;
    exitBtn.textContent = 'Exit to Gate';
    exitBtn.addEventListener('click', () => {
      const dungeonId = this.currentDungeonId;
      this.hide();
      if (dungeonId) this.ports.onExitToGate(dungeonId);
    });
    footer.append(continueBtn, exitBtn);
    root.appendChild(footer);

    document.body.appendChild(root);
    this.root = root;
    this.hideTimer = setTimeout(() => this.hide(), AUTO_HIDE_MS);
  }

  hide(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.root?.remove();
    this.root = null;
    this.currentDungeonId = '';
  }

  dispose(): void {
    this.hide();
  }
}
