/**
 * DRIFT BOMB UI CONTROLLER
 * Wires the Drift Bomb round lifecycle to the player-visible HUD:
 * - Round state panel (phase, timer, alive counts, economy, bomb status)
 * - Buy menu (shown in buy_phase, hidden in action_phase)
 * - Plant / defuse interaction prompts (E key)
 * - Defuse progress bar + tether distance (while defusing)
 *
 * Listens to round state updates broadcast by DriftBombMode through the
 * GameModeContext, and is driven by the director calling update() each frame.
 */

import type { GameModeContext } from '../../../2-systems/gameplay/game/GameModeSystem';
import { DriftBombBuyMenu } from './DriftBombBuyMenu';
import { logEvent } from '@engine/1-kernel/core/public-api';

const HUD_ID = 'drift-bomb-hud';
const BUY_MENU_ID = 'drift-bomb-buy-menu';
const PROMPT_ID = 'drift-bomb-prompt';
const DEFUSE_BAR_ID = 'drift-bomb-defuse-bar';
const TETHER_ID = 'drift-bomb-tether';

/** Minimal slice of round state the UI needs. */
interface RoundUIState {
  phase: string;
  round: number;
  timeRemaining: number;
  attackersAlive: number;
  defendersAlive: number;
  bombPlanted: boolean;
  defusingActive: boolean;
  defuseProgress: number; // 0-1
  tetherDistance: number; // meters
  tetherMaxDistance: number; // meters
  tetherActive: boolean;
  canPlant: boolean;
  canDefuse: boolean;
  attackerEconomy: number;
  defenderEconomy: number;
}

/** Interaction target the UI should prompt for. */
type InteractionTarget =
  | { kind: 'plant'; siteId: string }
  | { kind: 'defuse' }
  | null;

export class DriftBombUIController {
  private ctx: GameModeContext | null = null;
  private hud: HTMLElement | null = null;
  private buyMenu: DriftBombBuyMenu | null = null;
  private prompt: HTMLElement | null = null;
  private defuseBar: HTMLElement | null = null;
  private tetherEl: HTMLElement | null = null;
  private disposeFns: Array<() => void> = [];
  private disposed = false;

  /** Current interaction target the UI should prompt for. */
  private interaction: InteractionTarget = null;

  constructor(playerId: string, initialBudget: number, entityId: string) {
    this.buyMenu = new DriftBombBuyMenu(playerId, initialBudget, entityId);
    this.buyMenu.initialize(BUY_MENU_ID);
    this.buyMenu.hide();
  }

  /**
   * Wire to the GameModeContext. Call once when the match starts.
   */
  attach(ctx: GameModeContext): void {
    if (this.disposed) return;
    this.ctx = ctx;

    this.ctx.broadcastEvent('drift_bomb_ui_ready', { mode: 'drift_bomb' });
    logEvent('drift_bomb_ui', 'UI controller attached');
  }

  /**
   * Poll-based update, called each frame by the director/mode. Reads round
   * state from the round manager and refreshes HUD + buy menu visibility.
   */
  update(roundState: RoundUIState): void {
    if (this.disposed) return;
    this.renderHUD(roundState);
    this.updateBuyMenuVisibility(roundState.phase);
    this.updatePrompt(roundState);
    this.updateDefuseBar(roundState);
    this.updateTether(roundState);
  }

  /**
   * Set the plant/defuse interaction target. Called when the player enters a
   * bomb site (plant) or approaches a planted bomb (defuse).
   */
  setInteraction(target: InteractionTarget): void {
    this.interaction = target;
    this.renderPrompt();
  }

  /**
   * Clear any pending interaction prompt.
   */
  clearInteraction(): void {
    this.interaction = null;
    this.renderPrompt();
  }

  /**
   * Open the buy menu (caller must ensure we are in buy_phase).
   */
  openBuyMenu(): void {
    this.buyMenu?.show();
  }

  /**
   * Close the buy menu.
   */
  closeBuyMenu(): void {
    this.buyMenu?.hide();
  }

  /** Get the confirmed loadout from the buy menu. */
  getLoadout() {
    return this.buyMenu?.confirmPurchase();
  }

  /** Reset the buy menu to initial state. */
  resetBuyMenu(): void {
    this.buyMenu?.resetPurchase();
  }

  // ─── Rendering ──────────────────────────────────────────────────────────

  private renderHUD(state: RoundUIState): void {
    if (!this.hud) this.hud = this.createHUD();
    if (!this.hud) return;

    const phaseColor = this.phaseColor(state.phase);
    const bombStatus = state.bombPlanted
      ? state.defusingActive ? 'DEFUSING' : 'PLANTED'
      : '—';

    this.hud.innerHTML = `
      <div style="position:absolute;top:10px;left:10px;background:rgba(0,0,0,0.75);padding:12px;border:2px solid ${phaseColor};font-family:monospace;color:#00ff00;font-size:13px;z-index:1000;min-width:280px;border-radius:4px;">
        <div style="font-size:15px;font-weight:bold;margin-bottom:6px;">DRIFT BOMB — Round ${state.round}</div>
        <div style="color:${phaseColor}">Phase: ${this.phaseLabel(state.phase)}</div>
        <div>Time: ${Math.max(0, Math.ceil(state.timeRemaining))}s</div>
        <div style="margin-top:4px;">Attackers: <span style="color:#ff5e5e">${state.attackersAlive}</span> &nbsp;|&nbsp; Defenders: <span style="color:#66d9ff">${state.defendersAlive}</span></div>
        <div>Bomb: <span style="color:#ffd166">${bombStatus}</span></div>
        <div style="margin-top:6px;font-size:11px;color:#aaa;">Economy — A: $${state.attackerEconomy} &nbsp;|&nbsp; D: $${state.defenderEconomy}</div>
      </div>
    `;
  }

  private updateBuyMenuVisibility(phase: string): void {
    if (phase === 'buy_phase') {
      this.buyMenu?.show();
    } else {
      this.buyMenu?.hide();
    }
  }

  private updatePrompt(state: RoundUIState): void {
    const target = this.interaction;
    if (!target) {
      this.hidePrompt();
      return;
    }

    const canAct = target.kind === 'plant' ? state.canPlant : state.canDefuse;
    if (!canAct) {
      this.hidePrompt();
      return;
    }

    if (!this.prompt) this.prompt = this.createPrompt();
    if (!this.prompt) return;

    const action = target.kind === 'plant' ? 'Plant Bomb' : 'Defuse Bomb';
    const site = target.kind === 'plant' ? ` (${target.siteId})` : '';
    this.prompt.innerHTML = `<strong>[ E ] ${action}${site}</strong>`;
    this.prompt.style.display = 'block';
  }

  private hidePrompt(): void {
    if (this.prompt) this.prompt.style.display = 'none';
  }

  private updateDefuseBar(state: RoundUIState): void {
    if (!state.defusingActive || state.defuseProgress <= 0) {
      this.defuseBar?.remove();
      this.defuseBar = null;
      return;
    }

    if (!this.defuseBar) this.defuseBar = this.createDefuseBar();
    if (!this.defuseBar) return;

    const pct = Math.round(state.defuseProgress * 100);
    this.defuseBar.style.width = `${pct}%`;
    this.defuseBar.setAttribute('aria-valuenow', String(pct));
  }

  private updateTether(state: RoundUIState): void {
    if (!state.tetherActive) {
      this.tetherEl?.remove();
      this.tetherEl = null;
      return;
    }

    if (!this.tetherEl) this.tetherEl = this.createTether();
    if (!this.tetherEl) return;

    const pct = state.tetherMaxDistance > 0
      ? Math.min(100, (state.tetherDistance / state.tetherMaxDistance) * 100)
      : 0;
    const color = pct > 80 ? '#ff5e5e' : pct > 50 ? '#ffd166' : '#66d9ff';
    this.tetherEl.innerHTML = `TETHER: ${Math.round(state.tetherDistance)}m / ${state.tetherMaxDistance}m`;
    this.tetherEl.style.borderColor = color;
    this.tetherEl.style.color = color;
  }

  // ─── DOM helpers ────────────────────────────────────────────────────────

  private createHUD(): HTMLElement | null {
    const el = document.createElement('div');
    el.id = HUD_ID;
    el.style.cssText = 'pointer-events:none;';
    document.body.appendChild(el);
    return el;
  }

  private createPrompt(): HTMLElement | null {
    const el = document.createElement('div');
    el.id = PROMPT_ID;
    el.style.cssText = [
      'position:fixed',
      'bottom:40%',
      'left:50%',
      'transform:translateX(-50%)',
      'background:rgba(0,0,0,0.8)',
      'padding:12px 24px',
      'border:2px solid #00ff00',
      'border-radius:8px',
      'font-family:monospace',
      'color:#00ff00',
      'font-size:16px',
      'z-index:9999',
      'pointer-events:none',
      'display:none',
    ].join(';');
    document.body.appendChild(el);
    return el;
  }

  private createDefuseBar(): HTMLElement | null {
    const container = document.createElement('div');
    container.id = DEFUSE_BAR_ID;
    container.style.cssText = [
      'position:fixed',
      'top:10px',
      'left:50%',
      'transform:translateX(-50%)',
      'width:300px',
      'height:10px',
      'background:rgba(0,0,0,0.5)',
      'border:2px solid #666',
      'border-radius:4px',
      'overflow:hidden',
      'z-index:1000',
      'pointer-events:none',
    ].join(';');

    const bar = document.createElement('div');
    bar.id = `${DEFUSE_BAR_ID}-fill`;
    bar.style.cssText = [
      'height:100%',
      'width:0%',
      'background:#ff4444',
      'transition:width 0.1s linear',
    ].join(';');
    container.appendChild(bar);

    document.body.appendChild(container);
    return bar;
  }

  private createTether(): HTMLElement | null {
    const el = document.createElement('div');
    el.id = TETHER_ID;
    el.style.cssText = [
      'position:fixed',
      'top:60px',
      'left:10px',
      'background:rgba(0,0,0,0.75)',
      'padding:6px 10px',
      'border:2px solid #66d9ff',
      'border-radius:4px',
      'font-family:monospace',
      'font-size:12px',
      'z-index:1000',
      'pointer-events:none',
    ].join(';');
    document.body.appendChild(el);
    return el;
  }

  private phaseColor(phase: string): string {
    switch (phase) {
      case 'buy_phase': return '#b8b060';
      case 'action_phase': return '#00ff00';
      case 'planting': return '#c09048';
      case 'drifting': return '#c09048';
      case 'defusing': return '#ff4444';
      case 'round_end': return '#9aa89a';
      default: return '#666666';
    }
  }

  private phaseLabel(phase: string): string {
    switch (phase) {
      case 'buy_phase': return 'BUY PHASE';
      case 'action_phase': return 'ACTION PHASE';
      case 'planting': return 'PLANTING';
      case 'drifting': return 'BOMB DRIFTING';
      case 'defusing': return 'DEFUSING';
      case 'round_end': return 'ROUND END';
      default: return phase.toUpperCase();
    }
  }

  /** Teardown: remove DOM and listeners. Call on mode teardown / P-toggle. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hud?.remove();
    this.hud = null;
    this.prompt?.remove();
    this.prompt = null;
    this.defuseBar?.remove();
    this.defuseBar = null;
    this.tetherEl?.remove();
    this.tetherEl = null;
    this.buyMenu?.destroy();
    this.buyMenu = null;
    this.disposeFns.forEach((fn) => fn());
    this.disposeFns = [];
  }
}
