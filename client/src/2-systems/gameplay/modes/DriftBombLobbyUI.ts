/**
 * DRIFT BOMB LOBBY UI — HTML overlay for pre-match team/model selection.
 * CS:GO style: pick team, pick player model, ready up, host starts match.
 *
 * Driven by DriftBombLobby state changes. Renders pure HTML/CSS into a
 * fixed overlay element; no three.js dependency.
 */

import type { DriftBombLobby, LobbyState, LobbyTeam } from './DriftBombLobby';
import { LOBBY_ARCHETYPES } from './DriftBombLobby';
import type { TropicalHorrorArchetypeId } from '@engine/2-systems/ArchetypeDefinitions';

const LOBBY_ID = 'drift-bomb-lobby';

interface LobbyUIOptions {
  lobby: DriftBombLobby;
  onStartMatch: () => void;
}

export class DriftBombLobbyUI {
  private lobby: DriftBombLobby;
  private onStartMatch: () => void;
  private el: HTMLElement | null = null;
  private unsub: (() => void) | null = null;

  constructor(opts: LobbyUIOptions) {
    this.lobby = opts.lobby;
    this.onStartMatch = opts.onStartMatch;
  }

  /** Show the lobby overlay. */
  show(): void {
    if (this.el) {
      this.el.style.display = 'flex';
      this.render();
      return;
    }

    this.el = document.createElement('div');
    this.el.id = LOBBY_ID;
    this.el.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'width:100vw',
      'height:100vh',
      'background:rgba(8,10,16,0.94)',
      'display:flex',
      'flex-direction:column',
      'align-items:center',
      'justify-content:center',
      'z-index:3000',
      'font-family:monospace',
      'color:#e8e8e8',
      'overflow:auto',
    ].join(';');

    document.body.appendChild(this.el);
    this.render();
  }

  /** Hide the lobby overlay. */
  hide(): void {
    if (this.el) this.el.style.display = 'none';
  }

  /** Remove the overlay entirely. */
  destroy(): void {
    if (this.el && this.el.parentElement) {
      this.el.parentElement.removeChild(this.el);
    }
    this.el = null;
    this.unsub?.();
    this.unsub = null;
  }

  /** Bind to lobby state changes. Call once after show(). */
  bind(): void {
    this.unsub = this.lobby.onChange(() => {
      this.render();
    });
  }

  private render(): void {
    if (!this.el) return;

    const state = this.lobby.getState();
    const local = this.lobby.getLocalPlayer();
    const isHost = local ? this.lobby.isHost(local.playerId) : false;
    const allReady = this.lobby.allReady();

    const teamColor = (team: LobbyTeam): string => {
      switch (team) {
        case 'attacker': return '#c0392b';
        case 'defender': return '#2980b9';
        case 'spectator': return '#7f8c8d';
        default: return '#666666';
      }
    };

    const archetypeLabel = (id: TropicalHorrorArchetypeId): string => {
      const a = LOBBY_ARCHETYPES.find((x) => x.id === id);
      return a ? a.name : id;
    };

    const playerRows = state.players
      .map((p) => {
        const isLocal = local && p.playerId === local.playerId;
        const readyBadge = p.ready ? '<span style="color:#00ff00;">READY</span>' : '<span style="color:#ff4444;">NOT READY</span>';
        const hostBadge = p.isHost ? ' <span style="color:#f1c40f;">[HOST]</span>' : '';
        return `
          <div style="display:flex;align-items:center;gap:12px;padding:8px 14px;background:rgba(255,255,255,0.04);border-radius:4px;margin-bottom:6px;border:1px solid ${isLocal ? '#00ff00' : 'rgba(255,255,255,0.1)'};">
            <div style="font-weight:bold;color:${teamColor(p.team)}">${p.team.toUpperCase()}</div>
            <div style="flex:1;">${p.name}${hostBadge}</div>
            <div style="color:#bdc3c7;font-size:11px;">${archetypeLabel(p.archetype)}</div>
            <div>${readyBadge}</div>
          </div>
        `;
      })
      .join('');

    const localTeam = local?.team ?? 'attacker';
    const localArchetype = local?.archetype ?? 'obsidian-ravager';

    const teamButtons = ['attacker', 'defender', 'spectator'] as LobbyTeam[];
    const teamHtml = teamButtons
      .map((t) => {
        const active = localTeam === t ? 'background:#00ff00;color:#000;' : 'opacity:0.7;';
        return `<button onclick="window.driftBombLobbyUI?.setTeam('${t}')" style="padding:8px 16px;margin:4px;border:2px solid ${teamColor(t)};color:${teamColor(t)};background:rgba(0,0,0,0.3);cursor:pointer;font-family:monospace;font-weight:bold;border-radius:4px;${active}">${t.toUpperCase()}</button>`;
      })
      .join('');

    const modelHtml = LOBBY_ARCHETYPES.map((m) => {
      const active = localArchetype === m.id ? 'background:#00ff00;color:#000;' : 'opacity:0.7;';
      return `<button onclick="window.driftBombLobbyUI?.setArchetype('${m.id}')" style="padding:8px 16px;margin:4px;border:2px solid #7f8c8d;color:#bdc3c7;background:rgba(0,0,0,0.3);cursor:pointer;font-family:monospace;font-weight:bold;border-radius:4px;${active}">${m.name}</button>`;
    }).join('');

    const readyBtn = local?.ready ? 'UNREADY' : 'READY';
    const readyColor = local?.ready ? '#ff4444' : '#00ff00';

    const startBtn = isHost
      ? `<button onclick="window.driftBombLobbyUI?.startMatch()" ${!allReady ? 'disabled' : ''} style="padding:12px 32px;margin-top:16px;background:${allReady ? '#00ff00' : '#444'};color:#000;border:2px solid #00ff00;cursor:${allReady ? 'pointer' : 'not-allowed'};font-family:monospace;font-weight:bold;font-size:16px;border-radius:4px;">START MATCH</button>`
      : '<div style="margin-top:16px;color:#7f8c8d;">Waiting for host to start match…</div>';

    this.el.innerHTML = `
      <div style="background:rgba(10,12,20,0.96);padding:40px 56px;border:2px solid #00ff00;border-radius:8px;max-width:700px;text-align:center;">
        <div style="font-size:28px;font-weight:bold;letter-spacing:6px;color:#00ff00;margin-bottom:8px;">DRIFT BOMB</div>
        <div style="font-size:14px;color:#aaa;margin-bottom:24px;">Pre-match lobby · Choose your team and model</div>

        <div style="text-align:left;margin-bottom:24px;">
          <div style="font-size:16px;font-weight:bold;color:#00ff00;margin-bottom:12px;">PLAYERS</div>
          <div>${playerRows || '<div style="color:#7f8c8d;">No players yet</div>'}</div>
        </div>

        <div style="margin-bottom:24px;">
          <div style="font-size:16px;font-weight:bold;color:#00ff00;margin-bottom:12px;">TEAM</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">${teamHtml}</div>
        </div>

        <div style="margin-bottom:24px;">
          <div style="font-size:16px;font-weight:bold;color:#00ff00;margin-bottom:12px;">PLAYER MODEL</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">${modelHtml}</div>
        </div>

        <div style="margin-bottom:24px;">
          <button onclick="window.driftBombLobbyUI?.toggleReady()" style="padding:12px 24px;background:${readyColor};color:#000;border:2px solid ${readyColor};cursor:pointer;font-family:monospace;font-weight:bold;font-size:14px;border-radius:4px;">${readyBtn}</button>
        </div>

        ${startBtn}

        <div style="margin-top:20px;font-size:11px;color:#7f8c8d;">
          Attackers plant the drift bomb · Defenders defuse it · Spectators watch
        </div>
      </div>
    `;

    // Expose for inline onclick handlers
    (window as any).driftBombLobbyUI = this;
  }

  private setTeam(team: LobbyTeam): void {
    this.lobby.setTeam(team);
    this.render();
  }

  private setArchetype(archetype: TropicalHorrorArchetypeId): void {
    this.lobby.setArchetype(archetype);
    this.render();
  }

  private toggleReady(): void {
    this.lobby.toggleReady();
    this.render();
  }

  private startMatch(): void {
    const local = this.lobby.getLocalPlayer();
    if (!local || !this.lobby.isHost(local.playerId)) return;
    this.onStartMatch();
  }
}
