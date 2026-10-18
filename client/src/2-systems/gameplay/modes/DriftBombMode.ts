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
import { DriftBombUIController } from '@engine/2-systems/gameplay/modes/DriftBombUIController';

// ─── DriftBomb Class System ───────────────────────────────────────────────
export type DriftBombClass = 'attacker' | 'defender' | 'sniper' | 'support' | 'assault';

export interface PlayerClassInfo {
  playerId: string;
  class: DriftBombClass;
  chosenAt: number; // frame when chosen
}

const DRIFT_BOMB_MODE_DEBUG = false;
function debugDriftBombMode(...args: unknown[]): void {
  if (DRIFT_BOMB_MODE_DEBUG) {
    console.log(...args);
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
  public uiController: DriftBombUIController | null = null;
  // Class selection state
  private playerClassChoices = new Map<string, DriftBombClass>(); // playerId -> class
  private awaitingClassSelection = false;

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
        this.playerClassChoices.clear();
        this.playerAssignments.clear();

        // Class selection phase: wait for players to choose classes before team assignment
        if (playerIds.length <= 1) {
          this.awaitingClassSelection = true;
          this.awaitingLocalSetup = true;
          this.lastPhase = 'idle';
          this.roundStartTime = Engine.time.now();
          debugDriftBombMode('[DriftBombMode] Waiting for player class selection before team assignment.');
          logEvent('drift_bomb', 'Awaiting class selection');
          return;
        }

        // Multiple players: proceed with class selection UI
        this.awaitingClassSelection = false;
        this.awaitingLocalSetup = false;
        this.roundManager.initializeMatch(playerIds);

        // Wire the UI controller once we know the local player.
        const localPlayerId = playerIds[0];
        if (localPlayerId && !this.uiController) {
          this.uiController = new DriftBombUIController(localPlayerId, 2400, `entity_${localPlayerId}`);
          this.uiController.attach(ctx);
        }

        // Show class selection UI to all players
        this.broadcastClassSelectionUI();

        // Wait for players to choose classes before assigning teams
        // Team assignment will happen after all choices received
      }
    });
  }

  onPlayerJoin(ctx: GameModeContext, playerId: string): void {
    const players = ctx.getPlayers();

    // If match not yet started, reinitialize with new player count
    if (this.lastPhase === 'idle') {
      this.onInit(ctx);
      return;
    }

    // Handle class selection state
    if (this.awaitingClassSelection) {
      // Show class selection UI to new player
      this.showClassSelectionUI(playerId);
      return;
    }

    // Late join after class selection - assign to balanced team
    const attackerCount = Array.from(this.playerAssignments.values()).filter((e) => e.team === 'attacker').length;
    const defenderCount = Array.from(this.playerAssignments.values()).filter((e) => e.team === 'defender').length;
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

  private showClassSelectionUI(playerId: string): void {
    const classOptions: DriftBombClass[] = ['attacker', 'defender', 'sniper', 'support', 'assault'];

    this.contextRef?.broadcastEvent('class_selection_available', {
      playerId,
      mode: this.name,
      classOptions,
      currentChoices: Array.from(this.playerClassChoices.entries()),
    });
  }

  /** Broadcast the class selection UI to all connected players. */
  private broadcastClassSelectionUI(): void {
    const players = this.contextRef?.getPlayers() ?? [];
    for (const player of players) {
      this.showClassSelectionUI(player.id);
    }
  }

  onClassChoice(ctx: GameModeContext, playerId: string, chosenClass: DriftBombClass): void {
    this.playerClassChoices.set(playerId, chosenClass);
    
    debugDriftBombMode(`[DriftBombMode] Player "${playerId}" chose class: ${chosenClass}`);
    logEvent('drift_bomb', `Player ${playerId} chose class ${chosenClass}`);
    
    // Check if all players have chosen classes
    const allChosen = Array.from(this.playerClassChoices.keys()).length >= 
      (ctx.getPlayers().length || 1);
    
    if (allChosen) {
      this.finalizeTeamAssignmentBasedOnClasses();
    }
    
    // Broadcast updated choices
    this.broadcastClassSelectionUI();
  }

  private finalizeTeamAssignmentBasedOnClasses(): void {
    const players = this.contextRef?.getPlayers() || [];
    
    // Reset assignments
    this.playerAssignments.clear();
    
    // Assign teams based on class choice
    for (const player of players) {
      const chosenClass = this.playerClassChoices.get(player.id);
      const team = chosenClass === 'attacker' || chosenClass === 'sniper' ? 'attacker' : 'defender';
      
      this.playerAssignments.set(player.id, {
        playerId: player.id,
        team,
        spawned: false,
      });
      
      debugDriftBombMode(`[DriftBombMode] Player "${player.id}" assigned to ${team} class: ${chosenClass}`);
    }
    
    // Start the round
    this.roundManager.startNextRound();
    this.lastPhase = 'buy_phase';
    this.roundStartTime = Engine.time.now();
    
    debugDriftBombMode('[DriftBombMode] Team assignment complete - buy phase starting.');
    logEvent('drift_bomb', 'Team assignment complete, buy phase started');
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
  }

  onTick(ctx: GameModeContext, dt: number): void {
    if (this.awaitingLocalSetup) {
      this.broadcastRoundState(ctx);
      return;
    }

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
        defuseProgress: state.phase === 'defusing' && state.defuseStartFrame != null
          ? Math.min(1, (this.roundManager.getFrameCounter() - state.defuseStartFrame) / 60 / 40)
          : 0,
        tetherDistance: 0, // overridden by LocalController with real player distance
        tetherMaxDistance: 15,
        tetherActive: state.phase === 'defusing' && !!state.defusingBy,
        canPlant: false, // filled by LocalController via setInteraction + attemptPlant validation
        canDefuse: false, // filled by LocalController via setInteraction + attemptDefuse validation
        attackerEconomy: this.roundManager.getAttackerEconomy(),
        defenderEconomy: this.roundManager.getDefenderEconomy(),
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
        debugDriftBombMode('[DriftBombMode] BUY PHASE: Players have 20 seconds to buy equipment');
        break;

      case 'action_phase':
        ctx.broadcastEvent('phase_change', { phase: 'action_phase' });
        this.roundStartTime = Engine.time.now();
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
    const overriddenWeapons = this.localSpawnWeaponOverrides.get(playerId) ?? null;
    const weapons = overriddenWeapons && overriddenWeapons.length > 0
      ? [...overriddenWeapons]
      : ['pistol'];

    // Loadout depends on team
    return {
      weapons,
      startAmmo: {
        pistol: { current: 24, reserve: 120 },
      },
      maxHealth: 100,
      maxMana: 0,
      maxShield: 0,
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
   * Attacker attempts to plant the bomb at the given world position.
   * Returns false if the plant is rejected (wrong team, dead, wrong phase).
   */
  public attemptPlant(playerId: string, bombPosition: { x: number; y: number; z: number; epoch: number }): boolean {
    const state = this.roundManager.getState();
    if (state.phase !== 'action_phase') {
      debugDriftBombMode('[DriftBombMode] Plant rejected: not in action phase');
      return false;
    }
    const team = this.roundManager.getTeam(playerId);
    if (team !== 'attacker') {
      debugDriftBombMode('[DriftBombMode] Plant rejected: player is not an attacker');
      return false;
    }
    if (!this.roundManager.isPlayerAlive(playerId)) {
      debugDriftBombMode('[DriftBombMode] Plant rejected: player is dead');
      return false;
    }

    this.roundManager.plantBomb(playerId, bombPosition);
    logEvent('drift_bomb', `Player ${playerId} planted bomb`);
    return true;
  }

  /**
   * Defender attempts to start defusing the bomb.
   * Returns false if the defuse is rejected (wrong team, dead, wrong phase).
   */
  public attemptDefuse(playerId: string): boolean {
    const state = this.roundManager.getState();
    if (state.phase !== 'drifting' && state.phase !== 'action_phase') {
      debugDriftBombMode('[DriftBombMode] Defuse rejected: not in drifting/action phase');
      return false;
    }
    const team = this.roundManager.getTeam(playerId);
    if (team !== 'defender') {
      debugDriftBombMode('[DriftBombMode] Defuse rejected: player is not a defender');
      return false;
    }
    if (!this.roundManager.isPlayerAlive(playerId)) {
      debugDriftBombMode('[DriftBombMode] Defuse rejected: player is dead');
      return false;
    }

    this.roundManager.startDefuse(playerId);
    logEvent('drift_bomb', `Player ${playerId} started defuse`);
    return true;
  }

  /**
   * Cancel an active defuse session for the given player.
   */
  public cancelDefuse(playerId: string): void {
    const state = this.roundManager.getState();
    if (state.phase !== 'defusing' || state.defusingBy !== playerId) return;

    // RoundManager has no public cancel; we transition back to drifting manually.
    // A full implementation would round-trip through the server; here we keep
    // the local round state consistent.
    this.roundManager.startBombDrift();
    logEvent('drift_bomb', `Player ${playerId} cancelled defuse`);
  }

  public beginLocalMatch(playerId: string, team: 'attacker' | 'defender'): void {
    if (!this.contextRef) {
      console.warn('[DriftBombMode] Cannot begin local match without an active context.');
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

