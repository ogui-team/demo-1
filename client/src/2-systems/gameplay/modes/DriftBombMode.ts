/**
 * DRIFT BOMB GAME MODE
 * Counter-Strike inspired competitive bomb defusal mode
 *
 * Full match lifecycle:
 * - Players split into ATTACKERS (bomb planters) and DEFENDERS (interceptors)
 * - Buy phase (20 sec): Players purchase weapons/utility
 * - Action phase (120 sec): Attackers plant bomb, defenders intercept
 * - Drifting (30 sec): Bomb moves along route
 * - Defusing (40 sec max): Defender tethered to bomb attempts defusal
 * - Round end: Winners determined, scores updated
 * - Match end: Best-of series complete
 *
 * Authority: Single-writer pattern through GameModeContext
 * Determinism: Frame-indexed timers for replay safety
 */

import {
  BaseGameMode,
  type GameModeContext,
  type SpawnLoadout,
} from '../game/GameModeSystem';
import { DriftBombRoundManager, type DriftBombRoundPhase } from '@engine/2-systems/gameplay/modes/DriftBombRoundManager';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { getWeaponDefinition } from '@shared/contracts';
import { DriftBombUIController } from '@engine/2-systems/gameplay/modes/DriftBombUIController';
import { DriftBombLobby } from '@engine/2-systems/gameplay/modes/DriftBombLobby';
import { DriftBombLobbyUI } from '@engine/2-systems/gameplay/modes/DriftBombLobbyUI';
import type { LobbyTeam } from '@engine/2-systems/gameplay/modes/DriftBombLobby';
import type { TropicalHorrorArchetypeId } from '@engine/2-systems/ArchetypeDefinitions';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

const DRIFT_BOMB_MODE_DEBUG = false;
function debugDriftBombMode(...args: unknown[]): void {
  if (DRIFT_BOMB_MODE_DEBUG) {
    getEngineLogger().debug('DriftBombMode', args.join(' ').replace('[DriftBombMode] ', ''));
  }
}

interface PlayerTeamAssignment {
  playerId: string;
  team: 'attacker' | 'defender';
  spawned: boolean;
}

export class DriftBombMode extends BaseGameMode {
  readonly name = 'drift_bomb';
  readonly displayName = 'Drift Bomb';

  private roundManager = new DriftBombRoundManager();
  private playerAssignments = new Map<string, PlayerTeamAssignment>();
  private localSpawnWeaponOverrides = new Map<string, string[]>();
  private lastPhase: DriftBombRoundPhase = 'idle';
  private roundStartTime = 0;
  private matchScore = { attackers: 0, defenders: 0 };
  private contextRef: GameModeContext | null = null;
  private awaitingLocalSetup = false;
  private uiController: DriftBombUIController | null = null;
  private lobby: DriftBombLobby | null = null;
  private lobbyUI: DriftBombLobbyUI | null = null;
  private localPlayerId: string | null = null;

  protected onInit(ctx: GameModeContext): void {
    this.contextRef = ctx;
    ctx.broadcastEvent('match_start', { mode: this.name });

    // CRITICAL: Load the map BEFORE match start to prevent spawning in the void
    ctx.broadcastEvent('load_driftbomb_map', {
      mapName: 'drift_bomb',
      async: true,
      onLoadComplete: () => {
        debugDriftBombMode('[DriftBombMode] Map loaded, proceeding with player spawn.');
        
        // Initialize match with current players
        const players = ctx.getPlayers();
        const playerIds = players.map((p) => p.id);
        this.playerAssignments.clear();

        // ── Lobby: team + model selection before buy phase ──
        this.lobby = new DriftBombLobby();
        this.lobby.attach(ctx, playerIds[0] ?? null);

        // Add all current players to the lobby.
        for (const p of players) {
          this.lobby.addPlayer(p.id, p.name);
        }

        // Wire UI controller + buy menu once we know the local player.
        const localPlayerId = playerIds[0];
        this.localPlayerId = localPlayerId ?? null;
        if (localPlayerId && !this.uiController) {
          this.uiController = new DriftBombUIController(localPlayerId, 2400, `entity_${localPlayerId}`);
          this.uiController.attach(ctx);

          // Connect buy menu confirm → loadout override + spend → round economy.
          this.uiController.connectBuyMenu(
            (loadout) => this.applyBuyLoadout(localPlayerId, loadout.weapons),
            (amount) => this.spendCredits(localPlayerId, amount),
          );
        }

        // Show lobby UI for the local player.
        if (localPlayerId && !this.lobbyUI) {
          this.lobbyUI = new DriftBombLobbyUI({
            lobby: this.lobby,
            onStartMatch: () => this.beginMatchFromLobby(ctx),
          });
          this.lobbyUI.show();
          this.lobbyUI.bind();
        }

        logEvent('drift_bomb', 'Lobby opened — waiting for players to pick team & model');
        return;
      }
    });
  }

  onPlayerJoin(ctx: GameModeContext, playerId: string): void {
    // If match not yet started (still in lobby), reinitialize
    if (this.lastPhase === 'idle') {
      this.onInit(ctx);
      return;
    }

    // Late join during lobby phase — add to lobby so they can pick team/model
    if (this.lobby && !this.lobby.getState().matchStarted) {
      const lobbyPlayers = ctx.getPlayers();
      const joining = lobbyPlayers.find((p) => p.id === playerId);
      if (joining) {
        this.lobby.addPlayer(joining.id, joining.name);
      }
      return;
    }

    // Late join after match started — assign to balanced team and spawn
    const allPlayers = ctx.getPlayers();
    const attackerCount = this.lobby?.getTeamPlayers('attacker').length ?? 0;
    const defenderCount = this.lobby?.getTeamPlayers('defender').length ?? 0;
    const team = attackerCount <= defenderCount ? 'attacker' : 'defender';

    this.playerAssignments.set(playerId, {
      playerId,
      team,
      spawned: false,
    });

    // Spawn late-joined player
    ctx.spawnPlayer(playerId);

    debugDriftBombMode(`[DriftBombMode] Player "${playerId}" joined as ${team} (late join)`);
    logEvent('drift_bomb', 'Player joined (late)');
  }

  /** Handle a lobby choice event from a remote player (via network broadcast). */
  handleLobbyChoice(playerId: string, choice: { team?: LobbyTeam; archetype?: TropicalHorrorArchetypeId; ready?: boolean }): void {
    this.lobby?.applyRemoteChoice(playerId, choice);
  }

  /** Host: begin the match from the lobby → buy phase. */
  private beginMatchFromLobby(ctx: GameModeContext): void {
    if (!this.lobby) return;

    const state = this.lobby.getState();
    const players = ctx.getPlayers();

    // Assign teams from lobby selections.
    this.playerAssignments.clear();
    for (const p of players) {
      const lobbyPlayer = state.players.find((lp) => lp.playerId === p.id);
      const team = lobbyPlayer?.team ?? 'attacker';
      this.playerAssignments.set(p.id, { playerId: p.id, team: team as 'attacker' | 'defender', spawned: false });
    }

    // Initialize the round manager with all player IDs.
    this.roundManager.initializeMatch(players.map((p) => p.id));

    // Hide lobby UI.
    this.lobbyUI?.hide();

    // Start buy phase.
    this.roundManager.startNextRound();
    this.lastPhase = 'buy_phase';
    this.roundStartTime = Engine.time.now();

    debugDriftBombMode('[DriftBombMode] Match started from lobby — buy phase');
    logEvent('drift_bomb', 'Match started from lobby');
  }

  onPlayerDeath(ctx: GameModeContext, playerId: string, _killerId?: string): void {
    // In Drift Bomb, players are eliminated for the round (no respawn)
    this.roundManager.eliminatePlayer(playerId);

    const state = this.roundManager.getState();
    debugDriftBombMode(
      `[DriftBombMode] Player "${playerId}" eliminated. Attackers alive: ${state.attackerScore.alive}, Defenders alive: ${state.defenderScore.alive}`
    );
    logEvent('drift_bomb', 'Player eliminated');
  }

  onEnd(_ctx: GameModeContext): void {
    this.uiController?.dispose();
    this.uiController = null;
    this.lobbyUI?.destroy();
    this.lobbyUI = null;
    this.lobby?.dispose();
    this.lobby = null;
  }

  onTick(ctx: GameModeContext, dt: number): void {
    // Update round manager each frame
    this.roundManager.update(dt);

    const currentState = this.roundManager.getState();
    const currentPhase = currentState.phase;

    // Handle phase transitions
    if (currentPhase !== this.lastPhase) {
      this.handlePhaseTransition(ctx, this.lastPhase, currentPhase);
      this.lastPhase = currentPhase;
    }

    // Phase-specific updates
    switch (currentPhase) {
      case 'buy_phase':
        // Placeholder: Buy menu managed by UI layer
        break;

      case 'action_phase':
        // Players are free to move and plant/intercept bomb
        break;

      case 'planting':
        // Bomb transitioning to planted state (1-2 frame delay)
        this.roundManager.startBombDrift();
        break;

      case 'drifting':
        // Bomb moving along route (handled by bomb controller)
        break;

      case 'defusing':
        // Defuse attempt in progress (tracked by defuse mechanic)
        break;

      case 'round_end':
        // Wait for UI to show scoreboard, then transition to next round
        const timeSinceEnd = (Engine.time.now() - this.roundStartTime) / 1000;
        if (timeSinceEnd > 5) {
          // After 5 seconds, prepare next round
          this.prepareNextRound(ctx);
        }
        break;

      case 'idle':
        // No-op
        break;
    }

    // Update HUD with current state
    this.broadcastRoundState(ctx);

    // Drive the UI controller each frame while in a match.
    if (this.uiController && this.lastPhase !== 'idle') {
      const state = this.roundManager.getState();
      this.uiController.update({
        phase: state.phase,
        round: state.roundNumber,
        timeRemaining: this.roundManager.getPhaseTimeRemaining(),
        attackersAlive: state.attackerScore.alive,
        defendersAlive: state.defenderScore.alive,
        bombPlanted: !!state.bombPlantedAt,
        defusingActive: state.phase === 'defusing',
      });
    }
  }

  private handlePhaseTransition(
    ctx: GameModeContext,
    fromPhase: DriftBombRoundPhase,
    toPhase: DriftBombRoundPhase
  ): void {
    debugDriftBombMode(`[DriftBombMode] Phase transition: ${fromPhase} -> ${toPhase}`);

    switch (toPhase) {
      case 'buy_phase':
        ctx.broadcastEvent('phase_change', { phase: 'buy_phase' });
        this.roundStartTime = Engine.time.now();
        // Reset buy menu to starting economy for the new round.
        const stateOnBuy = this.roundManager.getState();
        const localTeam = this.playerAssignments.get(this.localPlayerId ?? '')?.team ?? 'attacker';
        const startingEconomy =
          localTeam === 'attacker'
            ? stateOnBuy.attackerScore.economy
            : stateOnBuy.defenderScore.economy;
        this.uiController?.resetForNewRound(startingEconomy);
        // Release pointer lock so players can click the buy menu
        Engine.getPlayController()?.releasePointerLock();
        debugDriftBombMode('[DriftBombMode] BUY PHASE: Players have 20 seconds to buy equipment');
        break;

      case 'action_phase':
        ctx.broadcastEvent('phase_change', { phase: 'action_phase' });
        this.roundStartTime = Engine.time.now();
        // Re-acquire pointer lock for gameplay
        Engine.getPlayController()?.beginPlaySessionPointerCapture();
        debugDriftBombMode('[DriftBombMode] ACTION PHASE: Attackers attempt to plant bomb');
        break;

      case 'drifting':
        ctx.broadcastEvent('phase_change', { phase: 'drifting' });
        this.roundStartTime = Engine.time.now();
        debugDriftBombMode('[DriftBombMode] DRIFTING: Bomb is moving along route');
        break;

      case 'defusing':
        ctx.broadcastEvent('phase_change', { phase: 'defusing' });
        this.roundStartTime = Engine.time.now();
        debugDriftBombMode('[DriftBombMode] DEFUSING: Defender attempting to defuse while tethered');
        break;

      case 'round_end':
        this.roundStartTime = Engine.time.now();
        ctx.broadcastEvent('round_end', {
          winner: this.roundManager.getState().roundWinner,
          reason: this.roundManager.getState().winReason,
        });

        const state = this.roundManager.getState();
        if (state.roundWinner === 'attackers') {
          this.matchScore.attackers++;
        } else {
          this.matchScore.defenders++;
        }

        debugDriftBombMode(
          `[DriftBombMode] ROUND END: ${state.roundWinner} won (${state.winReason}). Match score: ${this.matchScore.attackers} - ${this.matchScore.defenders}`
        );
        break;
    }

    logEvent('drift_bomb', 'Phase changed');
  }

  private prepareNextRound(ctx: GameModeContext): void {
    // Check if match is over (best of 5: first to 3)
    if (this.matchScore.attackers >= 3 || this.matchScore.defenders >= 3) {
      const winner = this.matchScore.attackers >= 3 ? 'attackers' : 'defenders';
      ctx.broadcastEvent('match_end', JSON.stringify({ winner, finalScore: this.matchScore }));
      debugDriftBombMode(`[DriftBombMode] MATCH OVER: ${winner} won!`);
      logEvent('drift_bomb', 'Match ended');
      return;
    }

    // Preserve explicit team assignments across rounds.
    for (const assignment of this.playerAssignments.values()) {
      assignment.spawned = false;
    }

    for (const player of ctx.getPlayers()) {
      if (this.playerAssignments.has(player.id)) {
        ctx.spawnPlayer(player.id);
      }
    }

    // Start next round
    this.roundManager.startNextRound();
    this.roundStartTime = Engine.time.now();
    this.lastPhase = 'buy_phase';

    debugDriftBombMode(`[DriftBombMode] Starting round ${this.roundManager.getRoundNumber()}`);
    logEvent('drift_bomb', 'Round started');
  }

  private broadcastRoundState(ctx: GameModeContext): void {
    const state = this.roundManager.getState();
    const timeRemaining = this.roundManager.getPhaseTimeRemaining();

    ctx.broadcastEvent('round_state_update', {
      phase: state.phase,
      round: state.roundNumber,
      timeRemaining,
      attackersAlive: state.attackerScore.alive,
      defendersAlive: state.defenderScore.alive,
      bombPlanted: !!state.bombPlantedAt,
      defusingActive: state.phase === 'defusing',
    });
  }

  getSpawnLoadout(playerId: string): SpawnLoadout {
    // Spectators get no weapons — they only watch.
    const lobbyLoadout = this.lobby?.getSpawnLoadout(playerId);
    const isSpectator = lobbyLoadout?.team === 'spectator';

    const overriddenWeapons = this.localSpawnWeaponOverrides.get(playerId) ?? null;
    const weapons = isSpectator
      ? []
      : (overriddenWeapons && overriddenWeapons.length > 0
        ? [...overriddenWeapons]
        : lobbyLoadout?.weapons ?? ['pistol']);

    // Build start ammo from each weapon's definition (magazine + reserve).
    const startAmmo: Record<string, { current: number; reserve: number }> = {};
    for (const weaponId of weapons) {
      const def = getWeaponDefinition(weaponId);
      if (def) {
        startAmmo[weaponId] = {
          current: def.magazineSize ?? 24,
          reserve: def.initialReserveAmmo ?? 120,
        };
      } else {
        startAmmo[weaponId] = { current: 24, reserve: 120 };
      }
    }

    // Apply archetype-based appearance + stats from lobby selection.
    const archetype = lobbyLoadout?.archetype ?? 'basalt-guardian';
    const def = getWeaponDefinition('pistol'); // fallback for health baseline

    // Archetype-based health override (CS:GO style: different models have different base stats)
    let maxHealth = 100;
    let moveSpeed: number | undefined;
    let damageMultiplier: number | undefined;
    switch (archetype) {
      case 'basalt-guardian':
        maxHealth = 125;
        moveSpeed = 0.9;
        damageMultiplier = 1.0;
        break;
      case 'bone-weaver':
        maxHealth = 100;
        moveSpeed = 1.0;
        damageMultiplier = 1.0;
        break;
      case 'shadow-stalker':
        maxHealth = 85;
        moveSpeed = 1.15;
        damageMultiplier = 0.95;
        break;
      default:
        maxHealth = 100;
        moveSpeed = 1.0;
        damageMultiplier = 1.0;
        break;
    }

    return {
      weapons,
      startAmmo,
      maxHealth,
      maxMana: 0,
      maxShield: 0,
      playerClass: archetype,
      archetypeId: archetype,
      moveSpeed,
      damageMultiplier,
      conditionTags: [],
    };
  }

  // ─── External API (for UI/Systems) ─────────────────────────────────────

  public getRoundManager(): DriftBombRoundManager {
    return this.roundManager;
  }

  public getTeam(playerId: string): 'attacker' | 'defender' | null {
    return this.roundManager.getTeam(playerId);
  }

  public getMatchScore(): { attackers: number; defenders: number } {
    return { ...this.matchScore };
  }
  /**
   * Override team assignment for a local player (called by team-select UI).
   * Updates both the playerAssignments map and the round manager's team sets.
   */
  public setLocalTeam(playerId: string, team: 'attacker' | 'defender'): void {
    // Update local assignment map
    this.playerAssignments.set(playerId, { playerId, team, spawned: false });
    // Update round manager sets so getTeam() reflects the new assignment
    const state = this.roundManager.getState();
    const attackers = new Set(state.attackers);
    const defenders = new Set(state.defenders);
    if (team === 'attacker') {
      attackers.add(playerId);
      defenders.delete(playerId);
    } else {
      defenders.add(playerId);
      attackers.delete(playerId);
    }
    this.roundManager.reassignTeams(attackers, defenders);
    logEvent('drift_bomb', `Local player team set: ${team}`);
  }

  public setLocalSpawnWeapons(playerId: string, weapons: string[]): void {
    this.localSpawnWeaponOverrides.set(playerId, [...weapons]);
  }

  /**
   * Apply a confirmed buy-menu loadout to a player's spawn override.
   * Called by the UI controller when the player clicks CONFIRM.
   */
  public applyBuyLoadout(playerId: string, weaponIds: string[]): void {
    // Always keep at least one weapon; fall back to pistol if empty.
    const weapons = weaponIds.length > 0 ? weaponIds : ['pistol'];
    this.setLocalSpawnWeapons(playerId, weapons);
    debugDriftBombMode(
      `[DriftBombMode] Buy loadout applied for ${playerId}: ${weapons.join(', ')}`,
    );
    logEvent('drift_bomb', `Buy loadout applied: ${weapons.join(', ')}`);
  }

  /**
   * Record credits spent by a player's team during the buy phase.
   * Reduces the team's available economy for subsequent rounds.
   */
  public spendCredits(playerId: string, amount: number): void {
    const team = this.getTeam(playerId);
    if (!team) return;
    const teamKey = team === 'attacker' ? 'attackers' : 'defenders';
    this.roundManager.spendCredits(teamKey, amount);
  }

  public beginLocalMatch(playerId: string, team: 'attacker' | 'defender'): void {
    if (!this.contextRef) {
      getEngineLogger().warn('DriftBombMode', 'Cannot begin local match without an active context.');
      return;
    }

    this.awaitingLocalSetup = false;
    this.setLocalTeam(playerId, team);
    this.contextRef.spawnPlayer(playerId);
    this.roundManager.startNextRound();
    this.roundStartTime = Engine.time.now();
    this.lastPhase = 'idle';
    logEvent('drift_bomb', 'Local match started');
  }
}

