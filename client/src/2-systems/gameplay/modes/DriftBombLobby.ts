/**
 * DRIFT BOMB LOBBY — pre-match lobby state machine
 * CS:GO style: each player picks team + player model, readies up,
 * host starts the match → buy phase.
 *
 * Managed entirely by the local DriftBombMode instance; remote players'
 * choices arrive via GameModeContext.broadcastEvent('drift_bomb_lobby_choice', …).
 */

import type { GameModeContext } from '../game/GameModeSystem';
import type { TropicalHorrorArchetypeId } from '@engine/2-systems/ArchetypeDefinitions';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export type LobbyTeam = 'attacker' | 'defender' | 'spectator';

export interface LobbyPlayer {
  playerId: string;
  name: string;
  team: LobbyTeam;
  archetype: TropicalHorrorArchetypeId;
  ready: boolean;
  isHost: boolean;
}

export interface LobbyState {
  players: LobbyPlayer[];
  hostId: string | null;
  matchStarted: boolean;
}

export const LOBBY_ARCHETYPES: ReadonlyArray<{
  id: TropicalHorrorArchetypeId;
  name: string;
  desc: string;
}> = [
  {
    id: 'basalt-guardian',
    name: 'Basalt Guardian',
    desc: 'Heavy hitter. High health, slow.',
  },
  {
    id: 'bone-weaver',
    name: 'Bone Weaver',
    desc: 'Balanced. Spirit ward, ritual frenzy.',
  },
  {
    id: 'shadow-stalker',
    name: 'Shadow Stalker',
    desc: 'Fast. Venom drawn, canopy step.',
  },
  {
    id: 'basalt-guardian',
    name: 'Default Operator',
    desc: 'All-rounder. Standard stats.',
  },
] as const;

export const DEFAULT_LOBBY_STATE: LobbyState = {
  players: [],
  hostId: null,
  matchStarted: false,
};

export class DriftBombLobby {
  private state: LobbyState = { ...DEFAULT_LOBBY_STATE };
  private ctx: GameModeContext | null = null;
  private localPlayerId: string | null = null;

  /** Callback fired when lobby state changes (for UI to re-render). */
  private onStateChange?: (state: LobbyState) => void;

  constructor() {}

  /** Bind to a GameModeContext. Call once when the mode activates. */
  attach(ctx: GameModeContext, localPlayerId: string): void {
    this.ctx = ctx;
    this.localPlayerId = localPlayerId;
    logEvent('drift_bomb_lobby', 'Lobby attached');
  }

  /** Register a state-change listener (UI). Returns an unsubscribe function. */
  onChange(cb: (state: LobbyState) => void): () => void {
    this.onStateChange = cb;
    return () => {
      this.onStateChange = undefined;
    };
  }

  getState(): Readonly<LobbyState> {
    return { ...this.state, players: [...this.state.players] };
  }

  getLocalPlayer(): LobbyPlayer | null {
    if (!this.localPlayerId) return null;
    return this.state.players.find((p) => p.playerId === this.localPlayerId) ?? null;
  }

  isHost(playerId: string): boolean {
    return this.state.hostId === playerId;
  }

  /** Call when a player joins (host is first player). */
  addPlayer(playerId: string, name: string): void {
    if (this.state.players.some((p) => p.playerId === playerId)) return;

    const isHost = this.state.hostId === null || this.state.players.length === 0;
    if (isHost) {
      this.state.hostId = playerId;
    }

    this.state.players.push({
      playerId,
      name,
      team: 'attacker',
      archetype: 'basalt-guardian',
      ready: false,
      isHost,
    });

    this.broadcastState();
    logEvent('drift_bomb_lobby', `Player joined: ${name} (${playerId})`);
  }

  removePlayer(playerId: string): void {
    this.state.players = this.state.players.filter((p) => p.playerId !== playerId);
    // Reassign host if the host left
    if (this.state.hostId === playerId && this.state.players.length > 0) {
      this.state.hostId = this.state.players[0].playerId;
      this.state.players[0].isHost = true;
    } else if (this.state.players.length === 0) {
      this.state.hostId = null;
    }
    this.broadcastState();
  }

  /** Remote player applied a choice (team/model/ready). */
  applyRemoteChoice(playerId: string, choice: Partial<LobbyPlayer>): void {
    const idx = this.state.players.findIndex((p) => p.playerId === playerId);
    if (idx < 0) return;
    this.state.players[idx] = { ...this.state.players[idx], ...choice };
    this.broadcastState();
  }

  /** Local player sets their team. */
  setTeam(team: LobbyTeam): void {
    const player = this.getLocalPlayer();
    if (!player) return;
    this.applyRemoteChoice(this.localPlayerId ?? '', { team });
  }

  /** Local player sets their model/archetype. */
  setArchetype(archetype: TropicalHorrorArchetypeId): void {
    this.applyRemoteChoice(this.localPlayerId ?? '', { archetype });
  }

  /** Local player toggles ready. */
  toggleReady(): void {
    const player = this.getLocalPlayer();
    if (!player) return;
    this.applyRemoteChoice(this.localPlayerId ?? '', { ready: !player.ready });
  }

  /** Host starts the match. */
  startMatch(): void {
    if (!this.localPlayerId || !this.isHost(this.localPlayerId)) {
      getEngineLogger().warn('DriftBombLobby', 'Only the host can start the match.');
      return;
    }
    if (this.state.matchStarted) return;
    this.state.matchStarted = true;
    this.broadcastState();
    this.ctx?.broadcastEvent('drift_bomb_match_start', {
      lobby: this.getState(),
    });
    logEvent('drift_bomb_lobby', 'Match started by host');
  }

  private broadcastState(): void {
    const state = this.getState();
    this.ctx?.broadcastEvent('drift_bomb_lobby_state', state);
    this.onStateChange?.(state);
  }

  /** Get all players assigned to a team (excluding spectators). */
  getTeamPlayers(team: 'attacker' | 'defender'): LobbyPlayer[] {
    return this.state.players.filter((p) => p.team === team);
  }

  /** Get all spectators. */
  getSpectators(): LobbyPlayer[] {
    return this.state.players.filter((p) => p.team === 'spectator');
  }

  /** Check if all non-spectator players are ready. */
  allReady(): boolean {
    const nonSpec = this.state.players.filter((p) => p.team !== 'spectator');
    return nonSpec.length > 0 && nonSpec.every((p) => p.ready);
  }

  /** Build spawn loadout overrides from lobby selections. */
  getSpawnLoadout(playerId: string): { team: LobbyTeam; archetype: TropicalHorrorArchetypeId; weapons: string[] } {
    const player = this.state.players.find((p) => p.playerId === playerId);
    if (!player) {
      return { team: 'attacker', archetype: 'basalt-guardian', weapons: ['pistol'] };
    }

    const weapons = player.team === 'spectator' ? [] : ['pistol'];
    return {
      team: player.team,
      archetype: player.archetype,
      weapons,
    };
  }

  dispose(): void {
    this.state = { ...DEFAULT_LOBBY_STATE };
    this.ctx = null;
    this.localPlayerId = null;
    this.onStateChange = undefined;
  }
}
