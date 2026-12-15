/**
 * Raid roster — the 4×4 frame grid, ready-check overlay and raid controls.
 *
 * Built ONCE per raid (16 persistent slots); the 10 Hz `update(dt)` only
 * rewrites text/bar widths that actually changed, so a 16-player raid costs
 * no DOM churn beyond the values themselves. The panel owns no rules: it
 * renders `RaidGroupState` and forwards commands; the server owns roles,
 * subgroups and the ready-check deadline.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  RAID_SUBGROUP_COUNT,
  type RaidCommand,
  type RaidGroupState,
  type RaidReadyCheck,
  type RaidRole,
} from '@shared/contracts';

export interface RaidPanelVitals {
  readonly health: number;
  readonly maxHealth: number;
  readonly dead: boolean;
  readonly distM: number | null;
}

export interface RaidPanelConfig {
  readonly localPlayerId: () => string | null;
  readonly getVitals: (playerId: string) => RaidPanelVitals | null;
  readonly onCommand: (command: RaidCommand) => void;
  readonly dungeonIds: readonly string[];
}

interface SlotDom {
  root: HTMLDivElement;
  name: HTMLDivElement;
  bar: HTMLDivElement;
  barFill: HTMLDivElement;
  badge: HTMLDivElement;
  lastKey: string;
}

const ROLE_GLYPH: Record<RaidRole, string> = { tank: 'T', healer: 'H', dps: 'D' };
const ROLE_COLOR: Record<RaidRole, string> = { tank: '#7ab5e8', healer: '#8fe8a8', dps: '#e8a87a' };
const UPDATE_INTERVAL_S = 0.1;

export class RaidPanel {
  private readonly root: HTMLDivElement;
  private readonly grid: HTMLDivElement;
  private readonly controls: HTMLDivElement;
  private readonly checkOverlay: HTMLDivElement;
  private readonly checkMarks: HTMLDivElement;
  private readonly slots: SlotDom[] = [];
  private raid: RaidGroupState | null = null;
  private check: RaidReadyCheck | null = null;
  private checkReceivedAtMs = 0;
  private partyPresent = false;
  private accumulator = UPDATE_INTERVAL_S;
  private disposed = false;

  constructor(
    private readonly config: RaidPanelConfig,
    host: HTMLElement | null = typeof document === 'undefined' ? null : document.body,
  ) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'left: 16px',
      'top: 250px',
      `z-index: ${OGUI.zDialog}`,
      `background: ${OGUI.bgPanel}`,
      'border: 1px solid rgba(200, 200, 200, 0.18)',
      'border-radius: 4px',
      'padding: 8px 10px',
      'display: none',
      'pointer-events: none',
      `color: ${OGUI.textPri}`,
      'font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'RAID';
    title.id = 'cs-raid-title';
    title.style.cssText = `color: ${OGUI.textSec}; font-size: 10px; letter-spacing: 0.12em; margin-bottom: 6px;`;
    this.root.appendChild(title);

    this.grid = document.createElement('div');
    this.grid.style.cssText = 'display: grid; grid-template-columns: repeat(4, 92px); gap: 4px;';
    this.root.appendChild(this.grid);

    this.controls = document.createElement('div');
    this.controls.style.cssText = 'display: flex; gap: 6px; margin-top: 8px; pointer-events: auto; flex-wrap: wrap; align-items: center;';
    this.root.appendChild(this.controls);

    this.checkOverlay = document.createElement('div');
    this.checkOverlay.style.cssText = [
      'position: fixed',
      'left: 50%',
      'top: 22%',
      'transform: translateX(-50%)',
      `z-index: ${OGUI.zDialog}`,
      `background: ${OGUI.bgPanel}`,
      'border: 1px solid rgba(200, 200, 200, 0.3)',
      'border-radius: 6px',
      'padding: 12px 16px',
      'display: none',
      'pointer-events: auto',
      `color: ${OGUI.textPri}`,
      'font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'text-align: center',
      'min-width: 280px',
    ].join(';');
    const checkTitle = document.createElement('div');
    checkTitle.textContent = 'READY CHECK';
    checkTitle.style.cssText = 'letter-spacing: 0.14em; margin-bottom: 6px;';
    this.checkOverlay.appendChild(checkTitle);
    this.checkMarks = document.createElement('div');
    this.checkMarks.style.cssText = 'display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px 10px; text-align: left; margin-bottom: 10px;';
    this.checkOverlay.appendChild(this.checkMarks);
    const checkRow = document.createElement('div');
    checkRow.style.cssText = 'display: flex; gap: 8px; justify-content: center;';
    const readyBtn = this.makeButton('Bereit');
    readyBtn.addEventListener('click', () => this.config.onCommand({ type: 'RAID_READY_CHECK_RESPONSE', ready: true }));
    const notReadyBtn = this.makeButton('Nicht bereit');
    notReadyBtn.addEventListener('click', () => this.config.onCommand({ type: 'RAID_READY_CHECK_RESPONSE', ready: false }));
    checkRow.append(readyBtn, notReadyBtn);
    this.checkOverlay.appendChild(checkRow);

    host?.appendChild(this.root);
    host?.appendChild(this.checkOverlay);
    this.rebuildControls();
  }

  dispose(): void {
    this.disposed = true;
    this.root.remove();
    this.checkOverlay.remove();
  }

  setPartyPresent(present: boolean): void {
    if (this.partyPresent === present) return;
    this.partyPresent = present;
    this.rebuildControls();
  }

  setRaid(raid: RaidGroupState | null): void {
    this.raid = raid;
    if (!raid) {
      this.root.style.display = 'none';
      this.check = null;
      this.checkOverlay.style.display = 'none';
      this.slots.length = 0;
      this.grid.replaceChildren();
      this.rebuildControls();
      return;
    }
    this.root.style.display = 'block';
    this.rebuildSlots();
    this.rebuildControls();
    this.accumulator = UPDATE_INTERVAL_S; // paint vitals on the next frame
  }

  setReadyCheck(check: RaidReadyCheck): void {
    this.check = check;
    this.checkReceivedAtMs = performance.now();
    this.checkOverlay.style.display = 'block';
    this.renderCheckMarks();
  }

  /** 10 Hz vitals paint. Cheap when nothing changed (per-slot key check). */
  update(dt: number): void {
    if (this.disposed || !this.raid) return;
    this.accumulator += dt;
    if (this.accumulator < UPDATE_INTERVAL_S) return;
    this.accumulator = 0;
    this.refreshSlots();

    if (this.check) {
      const localNow = performance.now();
      const remainingMs = this.check.expiresAtMs - this.check.startedAtMs - (localNow - this.checkReceivedAtMs);
      if (remainingMs <= 0) {
        this.check = null;
        this.checkOverlay.style.display = 'none';
      } else {
        this.renderCheckMarks();
      }
    }
  }

  private rebuildSlots(): void {
    this.grid.replaceChildren();
    this.slots.length = 0;
    if (!this.raid) return;
    const bySlot = new Map<string, (typeof this.raid.members)[number]>();
    for (const member of this.raid.members) bySlot.set(member.playerId, member);
    // Ordered by subgroup then join order — the 4×4 frame is subgroup-major.
    const ordered = [...this.raid.members].sort(
      (a, b) => a.subgroup - b.subgroup || a.joinedAtMs - b.joinedAtMs,
    );
    for (let i = 0; i < RAID_SUBGROUP_COUNT * 4; i += 1) {
      const member = ordered[i];
      const slot = this.makeSlot();
      this.grid.appendChild(slot.root);
      this.slots.push(slot);
      if (member) {
        void bySlot;
        slot.root.style.display = 'block';
      } else {
        slot.root.style.display = 'none';
      }
    }
    const title = this.root.querySelector('#cs-raid-title');
    if (title) title.textContent = `RAID ${ordered.length}/16`;
    this.refreshSlots();
  }

  private makeSlot(): SlotDom {
    const root = document.createElement('div');
    root.style.cssText = 'background: rgba(255,255,255,0.04); border: 1px solid rgba(200,200,200,0.12); border-radius: 3px; padding: 3px 5px; min-height: 34px;';
    const name = document.createElement('div');
    name.style.cssText = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 10px;';
    root.appendChild(name);
    const bar = document.createElement('div');
    bar.style.cssText = 'height: 5px; background: rgba(255,255,255,0.12); border-radius: 2px; margin-top: 3px; overflow: hidden;';
    const barFill = document.createElement('div');
    barFill.style.cssText = 'height: 100%; width: 100%; background: #7ac74f;';
    bar.appendChild(barFill);
    root.appendChild(bar);
    const badge = document.createElement('div');
    badge.style.cssText = 'font-size: 9px; color: #e85a4f; display: none;';
    badge.textContent = 'DOWNED';
    root.appendChild(badge);
    return { root, name, bar, barFill, badge, lastKey: '' };
  }

  private refreshSlots(): void {
    if (!this.raid) return;
    const ordered = [...this.raid.members].sort(
      (a, b) => a.subgroup - b.subgroup || a.joinedAtMs - b.joinedAtMs,
    );
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      const member = ordered[i];
      if (!member) {
        slot.root.style.display = 'none';
        continue;
      }
      slot.root.style.display = 'block';
      const vitals = this.config.getVitals(member.playerId);
      const pct = vitals && vitals.maxHealth > 0
        ? Math.max(0, Math.min(100, Math.round((vitals.health / vitals.maxHealth) * 100)))
        : -1;
      const outOfRange = vitals?.distM !== null && vitals?.distM !== undefined && vitals.distM > 70;
      const key = `${member.playerId}|${member.role}|${member.isLeader}|${pct}|${vitals?.dead === true}|${outOfRange === true}`;
      if (key === slot.lastKey) continue;
      slot.lastKey = key;
      slot.name.textContent = `${ROLE_GLYPH[member.role]} ${member.name}${member.isLeader ? ' ★' : ''}`;
      slot.name.style.color = outOfRange ? 'rgba(200,200,200,0.4)' : ROLE_COLOR[member.role];
      slot.barFill.style.width = pct < 0 ? '100%' : `${pct}%`;
      slot.barFill.style.background = pct < 0 ? '#7ac74f' : pct > 50 ? '#7ac74f' : pct > 25 ? '#e8b13a' : '#e85a4f';
      slot.badge.style.display = vitals?.dead === true ? 'block' : 'none';
    }
  }

  private renderCheckMarks(): void {
    if (!this.check || !this.raid) return;
    this.checkMarks.replaceChildren();
    const byId = new Map(this.raid.members.map((m) => [m.playerId, m.name]));
    for (const [playerId, answer] of Object.entries(this.check.responses)) {
      const row = document.createElement('div');
      const mark = answer === 'ready' ? '✓' : answer === 'not_ready' ? '✗' : '…';
      row.textContent = `${mark} ${byId.get(playerId) ?? playerId.slice(0, 8)}`;
      row.style.cssText = `color: ${answer === 'ready' ? '#8fe8a8' : answer === 'not_ready' ? '#e85a4f' : '#9d9683'};`;
      this.checkMarks.appendChild(row);
    }
  }

  private rebuildControls(): void {
    this.controls.replaceChildren();
    const localId = this.config.localPlayerId();
    if (!this.raid) {
      if (this.partyPresent) {
        const convert = this.makeButton('Convert to Raid');
        convert.addEventListener('click', () => this.config.onCommand({ type: 'RAID_CONVERT_FROM_PARTY' }));
        this.controls.appendChild(convert);
      }
      return;
    }
    const isLeader = localId !== null && this.raid.leaderId === localId;
    const isAssist = localId !== null && this.raid.assistIds.includes(localId);
    if (isLeader || isAssist) {
      const ready = this.makeButton('Ready Check');
      ready.addEventListener('click', () => this.config.onCommand({ type: 'RAID_READY_CHECK_START' }));
      this.controls.appendChild(ready);
    }
    if (isLeader) {
      const select = document.createElement('select');
      select.style.cssText = 'background: rgba(255,255,255,0.08); color: inherit; border: 1px solid rgba(200,200,200,0.25); font-size: 11px;';
      for (const dungeonId of this.config.dungeonIds) {
        const option = document.createElement('option');
        option.value = dungeonId;
        option.textContent = dungeonId;
        select.appendChild(option);
      }
      const start = this.makeButton('Start Raid');
      start.addEventListener('click', () => {
        this.config.onCommand({ type: 'RAID_START_INSTANCE', dungeonId: select.value });
      });
      this.controls.append(select, start);
    }
    const leave = this.makeButton('Leave');
    leave.addEventListener('click', () => this.config.onCommand({ type: 'RAID_LEAVE' }));
    this.controls.appendChild(leave);
  }

  private makeButton(label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'background: rgba(255,255,255,0.08); color: inherit; border: 1px solid rgba(200,200,200,0.25); border-radius: 3px; padding: 2px 8px; font-size: 11px; cursor: pointer;';
    return button;
  }
}
