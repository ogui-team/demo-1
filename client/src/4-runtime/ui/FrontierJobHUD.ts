/**
 * FrontierJobHUD — the persistent job / combat-lock readout.
 *
 * Shows three things the brief asks for, and nothing else:
 *   - the current job and faction,
 *   - the identity-masking pseudonym (blank while Unsworn),
 *   - the combat-lock countdown, and the desertion penalty when it applies.
 *
 * RENDER DISCIPLINE
 * -----------------
 * `update()` runs every frame, so it must not rebuild strings it does not need
 * to. The last-rendered values are cached as primitives and the DOM is only
 * touched when one of them changes. A countdown that ticks 1 → 0 rewrites one
 * `textContent`; a steady state rewrites nothing. This is the same discipline
 * AureliaVendorHUD uses for its gold readout.
 *
 * `window` is not used here at all — the HUD is driven entirely by injected
 * ports, which is why it can be constructed in a test with no DOM.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  FRONTIER_JOBS,
  type FrontierJobId,
  type FrontierJobState,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';

const STYLE = {
  root: [
    'position:fixed',
    // In the left column, UNDER the minimap rather than on top of it.
    //
    // This used to be `top:78px`, which was free while the corner minimap
    // HUD lived bottom-left. The map moved to `left:18px; top:18px` (190px
    // tall, z 7950 against this panel's 7900), so `top:78px` would have put
    // the job and faction readout underneath an opaque canvas. 18 + 190 + 18
    // = 226 is the map's own height plus the same gutter it uses everywhere,
    // so the two stack as one column: map first (what is around me), job
    // second (what I am doing).
    //
    // The debug overlay and the editor badge are the other two top-left
    // residents; both are opt-in and both are documented in the minimap's own
    // header, which now owns that corner.
    'left:18px', 'top:226px', 'padding:9px 14px',
    'background:rgba(14,13,11,0.82)',
    'border:1px solid #8a6a32',
    // Square, like every other panel in the engine. A 6px radius here was the
    // only rounded surface on the screen and read as a different component.
    'border-radius:0',
    'color:#efe4c8', 'z-index:7900', 'font-family:Georgia,serif',
    'font-size:13px', 'pointer-events:none', 'min-width:190px',
    'line-height:1.55',
  ].join(';'),
  job: 'font-size:15px;color:#f7d15c;',
  faction: 'font-size:11px;color:#8d8570;',
  alias: 'font-size:12px;color:#b9a877;',
  // Countdowns tick down to 0 and back up to 59, so the digit count changes
  // twice a minute. Without tabular figures the whole panel re-centres on each
  // of those, which on a per-frame update is a visible twitch next to a
  // health bar that is deliberately steady.
  combat: 'font-size:12px;color:#d8735f;font-variant-numeric:tabular-nums;',
  desertion: 'font-size:12px;color:#c05050;font-variant-numeric:tabular-nums;',
} as const;

/** The slices of the two gameplay systems this HUD reads. */
export interface FrontierJobHudPorts {
  /** Null until the mode is active. */
  getJobState: (() => FrontierJobState | null) | null;
  getCombatSeconds: ((entityId: string) => number) | null;
  getDesertionSeconds: ((entityId: string) => number) | null;
  /** Resolves the local player. Null ⇒ the HUD hides itself. */
  getPlayerId: (() => string | null) | null;
}

export class FrontierJobHUD {
  private root: HTMLDivElement | null = null;
  private readonly disposers: Array<() => void> = [];
  private active = false;

  // Cached last-rendered values, so a steady frame touches no DOM.
  private lastJobId: FrontierJobId | null = null;
  private lastPseudonym = '';
  private lastCombatSeconds = -1;
  private lastDesertionSeconds = -1;
  private lastDisguised = false;

  constructor(private readonly ports: FrontierJobHudPorts) {
    this.disposers.push(
      gameBus.on('gameModeStarted', ({ modeName }) => {
        this.setActive(modeName === 'aurelia_frontier');
      }),
    );
    this.disposers.push(
      gameBus.on('gameModeEnded', ({ modeName }) => {
        if (modeName === 'aurelia_frontier') this.setActive(false);
      }),
    );
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.root?.remove();
      this.root = null;
      // Reset the cache so the next session re-renders from scratch instead of
      // skipping a write whose value happens to match the last session's.
      this.lastJobId = null;
      this.lastPseudonym = '';
      this.lastCombatSeconds = -1;
      this.lastDesertionSeconds = -1;
      this.lastDisguised = false;
      return;
    }
    this.ensureRoot();
  }

  /** Called once per frame by the frontier director. */
  update(): void {
    if (!this.active) return;
    const root = this.ensureRoot();
    if (!root) return;

    const playerId = this.ports.getPlayerId?.() ?? null;
    if (!playerId) {
      // No player yet (still spawning): blank the panel rather than showing
      // the previous session's job.
      if (this.lastJobId !== null) {
        root.style.display = 'none';
        this.lastJobId = null;
      }
      return;
    }
    root.style.display = '';

    const state = this.ports.getJobState?.() ?? null;
    const jobId = state?.jobId ?? 'neutral';
    const pseudonym = state?.disguised ? state.pseudonym : '';
    const disguised = state?.disguised ?? false;

    if (jobId !== this.lastJobId || disguised !== this.lastDisguised) {
      this.renderJob(root, jobId, disguised);
      this.lastJobId = jobId;
      this.lastDisguised = disguised;
    }

    if (pseudonym !== this.lastPseudonym) {
      this.renderAlias(root, pseudonym);
      this.lastPseudonym = pseudonym;
    }

    const combat = Math.max(0, Math.ceil(this.ports.getCombatSeconds?.(playerId) ?? 0));
    if (combat !== this.lastCombatSeconds) {
      this.renderCombat(root, combat);
      this.lastCombatSeconds = combat;
    }

    const desertion = Math.max(0, Math.ceil(this.ports.getDesertionSeconds?.(playerId) ?? 0));
    if (desertion !== this.lastDesertionSeconds) {
      this.renderDesertion(root, desertion);
      this.lastDesertionSeconds = desertion;
    }
  }

  dispose(): void {
    while (this.disposers.length > 0) this.disposers.pop()?.();
    this.root?.remove();
    this.root = null;
    this.active = false;
  }

  // ── Rendering ──────────────────────────────────────────────────────────

  private ensureRoot(): HTMLDivElement | null {
    if (this.root) return this.root;
    if (typeof document === 'undefined') return null;
    const root = document.createElement('div');
    root.id = 'aurelia-job-hud';
    root.style.cssText = STYLE.root;
    document.body.appendChild(root);
    this.root = root;
    return root;
  }

  /**
   * Rebuilds the job line. Reuses the existing children and only rewrites
   * `textContent`, so the panel never re-lays-out from scratch.
   */
  private renderJob(root: HTMLDivElement, jobId: FrontierJobId, disguised: boolean): void {
    const definition = FRONTIER_JOBS[jobId];
    let line = root.querySelector<HTMLDivElement>('[data-hud-job]');
    if (!line) {
      line = document.createElement('div');
      line.dataset.hudJob = 'job';
      line.style.cssText = STYLE.job;
      root.appendChild(line);
      const faction = document.createElement('div');
      faction.dataset.hudJob = 'faction';
      faction.style.cssText = STYLE.faction;
      root.appendChild(faction);
    }
    const faction = root.querySelector<HTMLDivElement>('[data-hud-job="faction"]');
    // The disguise marker is the important part: a player reading "Hunter"
    // while actually being a Thief must be able to see that at a glance, or
    // the feature is a liability rather than a tool.
    line.textContent = disguised ? `${definition.label} (disguised)` : definition.label;
    if (faction) faction.textContent = definition.faction;
  }

  private renderAlias(root: HTMLDivElement, pseudonym: string): void {
    let line = root.querySelector<HTMLDivElement>('[data-hud-alias]');
    if (!line) {
      if (!pseudonym) return;
      line = document.createElement('div');
      line.dataset.hudAlias = 'alias';
      line.style.cssText = STYLE.alias;
      root.appendChild(line);
    }
    line.textContent = pseudonym ? `Known as ${pseudonym}` : '';
    if (!pseudonym) line.remove();
  }

  private renderCombat(root: HTMLDivElement, seconds: number): void {
    let line = root.querySelector<HTMLDivElement>('[data-hud-combat]');
    if (seconds <= 0) {
      line?.remove();
      return;
    }
    if (!line) {
      line = document.createElement('div');
      line.dataset.hudCombat = 'combat';
      line.style.cssText = STYLE.combat;
      root.appendChild(line);
    }
    line.textContent = `In combat — ${seconds}s`;
  }

  private renderDesertion(root: HTMLDivElement, seconds: number): void {
    let line = root.querySelector<HTMLDivElement>('[data-hud-desertion]');
    if (seconds <= 0) {
      line?.remove();
      return;
    }
    if (!line) {
      line = document.createElement('div');
      line.dataset.hudDesertion = 'desertion';
      line.style.cssText = STYLE.desertion;
      root.appendChild(line);
    }
    line.textContent = `Desertion penalty — ${seconds}s`;
  }
}
