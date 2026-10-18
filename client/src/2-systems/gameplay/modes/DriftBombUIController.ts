/**
 * DRIFT BOMB UI CONTROLLER
 * Wires the Drift Bomb round lifecycle to the player-visible HUD:
 * - Round state panel (phase, timer, alive counts, economy, bomb status)
 * - Buy menu (shown in buy_phase, hidden in action_phase)
 * - Plant / defuse interaction prompts (E key)
 *
 * Listens to `phase_change`, `round_state_update` and `round_end` events
 * broadcast by DriftBombMode through the GameModeContext.
 */

import type { GameModeContext } from '../../../2-systems/gameplay/game/GameModeSystem';
import {
  DriftBombBuyMenu,
  type PlayerLoadout,
} from './DriftBombBuyMenu';
import { logEvent } from '@engine/1-kernel/core/public-api';

const HUD_ID = 'drift-bomb-hud';
const BUY_MENU_ID = 'drift-bomb-buy-menu';
const PROMPT_ID = 'drift-bomb-prompt';

/** Minimal slice of round state the UI needs. */
interface RoundUIState {
  phase: string;
  round: number;
  timeRemaining: number;
  attackersAlive: number;
  defendersAlive: number;
  bombPlanted: boolean;
  defusingActive: boolean;
}

export class DriftBombUIController {
  private ctx: GameModeContext | null = null;
  private hud: HTMLElement | null = null;
  private buyMenu: DriftBombBuyMenu | null = null;
  private prompt: HTMLElement | null = null;
  private disposeFns: Array<() => void> = [];
  private disposed = false;

  /** Current interaction mode: 'plant' | 'defuse' | null. */
  private interaction: 'plant' | 'defuse' | null = null;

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

    // Phase changes are driven by the mode calling update() each frame —
    // GameModeContext only exposes broadcastEvent, not subscribe. See
    // DriftBombMode.onTick which drives this.uiController.update().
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
  }

  /**
   * Set the plant/defuse interaction target. Called when the player enters a
   * bomb site (plant) or approaches a planted bomb (defuse).
   */
  setInteraction(type: 'plant' | 'defuse' | null): void {
    this.interaction = type;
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

  /**
   * Wire the buy menu's confirm/spend callbacks to the mode. Call once
   * after construction so purchases flow into the round economy and
   * loadout overrides.
   */
  connectBuyMenu(
    onConfirm: (loadout: PlayerLoadout) => void,
    onSpend: (amount: number) => void,
  ): void {
    this.buyMenu?.setOnConfirm(onConfirm);
    this.buyMenu?.setOnSpend(onSpend);
  }

  /** Reset buy menu for a new round with the given starting budget. */
  resetForNewRound(budget: number): void {
    this.buyMenu?.resetForNewRound(budget);
  }

  /** Weapon preset keys from the confirmed loadout (empty until confirmed). */
  getConfirmedWeaponIds(): string[] {
    return this.buyMenu?.getState().currentLoadout.weapons ?? [];
  }

  private renderHUD(state: RoundUIState): void {
    if (!this.hud) this.hud = this.createHUD();
    if (!this.hud) return;

    const phaseColor = this.phaseColor(state.phase);
    const bombStatus = state.bombPlanted
      ? state.defusingActive ? 'DEFUSING' : 'PLANTED'
      : '—';

    this.hud.innerHTML = `
      <div style="position:absolute;top:10px;left:10px;background:rgba(0,0,0,0.7);padding:10px;border:2px solid ${phaseColor};font-family:monospace;color:#00ff00;font-size:13px;z-index:1000;min-width:260px;">
        <div><strong>DRIFT BOMB — Round ${state.round}</strong></div>
        <div style="color:${phaseColor}">Phase: ${this.phaseLabel(state.phase)}</div>
        <div>Time: ${Math.max(0, Math.ceil(state.timeRemaining))}s</div>
        <div>Attackers: ${state.attackersAlive} &nbsp;|&nbsp; Defenders: ${state.defendersAlive}</div>
        <div>Bomb: ${bombStatus}</div>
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
    if (!this.interaction) {
      this.hidePrompt();
      return;
    }
    if (!this.prompt) this.prompt = this.createPrompt();
    if (!this.prompt) return;

    const action = this.interaction === 'plant' ? 'Plant Bomb' : 'Defuse Bomb';
    this.prompt.innerHTML = `<strong>[ E ] ${action}</strong>`;
    this.prompt.style.display = 'block';
  }

  private hidePrompt(): void {
    if (this.prompt) this.prompt.style.display = 'none';
  }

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

  private renderPrompt(): void {
    if (!this.prompt) return;
    if (this.interaction === 'plant') {
      this.prompt.textContent = 'E - PLANT BOMB';
      this.prompt.style.display = 'block';
    } else if (this.interaction === 'defuse') {
      this.prompt.textContent = 'E - DEFUSE BOMB';
      this.prompt.style.display = 'block';
    } else {
      this.prompt.style.display = 'none';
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
    this.buyMenu?.destroy();
    this.buyMenu = null;
    this.disposeFns.forEach((fn) => fn());
    this.disposeFns = [];
  }
}
