/**
 * DRIFT BOMB ROUND MANAGER
 * Orchestrates the complete Drift Bomb match lifecycle
 *
 * Phases:
 * - IDLE: No match active
 * - BUY_PHASE: Players equip weapons (20 seconds)
 * - ACTION_PHASE: Attackers plant, defenders intercept (120 seconds)
 * - PLANTING: Bomb transitions to planted state
 * - DRIFTING: Bomb moves along route (30 seconds)
 * - DEFUSING: Defender tethered to bomb (40 seconds max)
 * - ROUND_END: Winners determined
 *
 * Authority: All state mutations are immutable snapshots
 * Determinism: All timers use frame-indexed counters for replay safety
 */

import { logEvent } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

const DRIFT_BOMB_DEBUG = false;
function debugDriftBomb(...args: unknown[]): void {
  if (DRIFT_BOMB_DEBUG) {
    getEngineLogger().debug('DriftBombRoundManager', args.join(' ').replace('[DriftBombRoundManager] ', ''));
  }
}

export interface DriftBombPosition {
  x: number;
  y: number;
  z: number;
  epoch: number;
}

export type DriftBombRoundPhase =
  | 'idle'
  | 'buy_phase'
  | 'action_phase'
  | 'planting'
  | 'drifting'
  | 'defusing'
  | 'round_end';

export type WinReason =
  | 'attackers_defused_bomb'
  | 'defenders_eliminated_all'
  | 'defenders_defused'
  | 'bomb_detonated'
  | 'time_expired'
  | 'round_reset';

export interface DriftBombTeamScore {
  teamId: 'attackers' | 'defenders';
  alive: number;
  eliminated: number;
  roundsWon: number;
  economy: number; // Total credits available
  spent: number;   // Credits spent this round
}

export interface DriftBombRoundState {
  phase: DriftBombRoundPhase;
  elapsedSeconds: number;
  maxPhaseSeconds: number;

  // Participants
  attackers: Set<string>; // Player IDs
  defenders: Set<string>;
  alivePlayers: Map<string, 'attacker' | 'defender'>;
  eliminatedPlayers: Set<string>;

  // Objective state
  bombPlantedAt?: number; // Frame when bomb was planted
  bombPlantedBy?: string; // Attacker ID
  bombPosition?: DriftBombPosition;
  driftingUntilFrame?: number;
  defusingBy?: string; // Defender ID currently defusing
  defuseStartFrame?: number;

  // Scoring
  attackerScore: DriftBombTeamScore;
  defenderScore: DriftBombTeamScore;
  roundNumber: number;

  // Match end
  matchWinner?: 'attackers' | 'defenders' | 'draw';
  roundWinner?: 'attackers' | 'defenders';
  winReason?: WinReason;
}

const DEFAULT_BUY_PHASE_SECONDS = 20;
const DEFAULT_ACTION_PHASE_SECONDS = 120;
const DEFAULT_DRIFT_SECONDS = 30;
const DEFAULT_DEFUSE_SECONDS = 40;
const DEFAULT_ROUND_END_SECONDS = 5;

export class DriftBombRoundManager {
  private _state: DriftBombRoundState;
  private _frameCounter = 0;
  private _phaseStartFrame = 0;
  /** The phase a defuse interrupted, so a cancel can restore it. */
  private _phaseBeforeDefuse: DriftBombRoundPhase = 'action_phase';

  constructor() {
    this._state = this.createDefaultState();
  }

  private createDefaultState(): DriftBombRoundState {
    return {
      phase: 'idle',
      elapsedSeconds: 0,
      maxPhaseSeconds: 0,
      attackers: new Set(),
      defenders: new Set(),
      alivePlayers: new Map(),
      eliminatedPlayers: new Set(),
      attackerScore: {
        teamId: 'attackers',
        alive: 0,
        eliminated: 0,
        roundsWon: 0,
        economy: 2400,
        spent: 0,
      },
      defenderScore: {
        teamId: 'defenders',
        alive: 0,
        eliminated: 0,
        roundsWon: 0,
        economy: 2400,
        spent: 0,
      },
      roundNumber: 1,
    };
  }

  /**
   * Initialize a new match with given players.
   * Splits players into attackers (50%) and defenders (50%).
   */
  initializeMatch(playerIds: string[]): void {
    const mid = Math.ceil(playerIds.length / 2);
    const attackerIds = playerIds.slice(0, mid);
    const defenderIds = playerIds.slice(mid);

    this._state = this.createDefaultState();
    this._state.roundNumber = 1;

    for (const pid of attackerIds) {
      this._state.attackers.add(pid);
      this._state.alivePlayers.set(pid, 'attacker');
    }

    for (const pid of defenderIds) {
      this._state.defenders.add(pid);
      this._state.alivePlayers.set(pid, 'defender');
    }

    this._state.attackerScore.alive = attackerIds.length;
    this._state.defenderScore.alive = defenderIds.length;

    debugDriftBomb(
      `[DriftBombRoundManager] Match initialized: ${attackerIds.length} attackers, ${defenderIds.length} defenders`
    );
    logEvent('drift_bomb', 'Match initialized');
  }

  /**
   * Start the next round — begins buy phase.
   */
  startNextRound(): void {
    if (this._state.phase === 'round_end') {
      this._state.roundNumber += 1;
    }
    this.enterBuyPhase();
  }

  /**
   * Enter BUY_PHASE — players have 20 seconds to purchase equipment.
   */
  enterBuyPhase(): void {
    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'buy_phase';
    this._state.elapsedSeconds = 0;
    this._state.maxPhaseSeconds = DEFAULT_BUY_PHASE_SECONDS;
    this._state.bombPlantedAt = undefined;
    this._state.bombPlantedBy = undefined;
    this._state.bombPosition = undefined;
    this._state.driftingUntilFrame = undefined;
    this._state.defusingBy = undefined;
    this._state.defuseStartFrame = undefined;
    this._state.roundWinner = undefined;
    this._state.winReason = undefined;
    this._state.eliminatedPlayers.clear();
    this._state.alivePlayers.clear();

    // Reset alive players from current rosters
    for (const pid of this._state.attackers) {
      this._state.alivePlayers.set(pid, 'attacker');
    }
    for (const pid of this._state.defenders) {
      this._state.alivePlayers.set(pid, 'defender');
    }

    this._state.attackerScore.alive = this._state.attackers.size;
    this._state.defenderScore.alive = this._state.defenders.size;
    this._state.attackerScore.spent = 0;
    this._state.defenderScore.spent = 0;

    debugDriftBomb(`[DriftBombRoundManager] ROUND ${this._state.roundNumber}: BUY PHASE started`);
    logEvent('drift_bomb', 'Buy phase started');
  }

  /**
   * Transition from BUY_PHASE to ACTION_PHASE after timer expires or skip.
   */
  enterActionPhase(): void {
    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'action_phase';
    this._state.maxPhaseSeconds = DEFAULT_ACTION_PHASE_SECONDS;

    debugDriftBomb(`[DriftBombRoundManager] ROUND ${this._state.roundNumber}: ACTION PHASE started`);
    logEvent('drift_bomb', 'Action phase started');
  }

  /**
   * Attacker plants bomb — bomb now placed and begins drifting.
   *
   * Returns whether the plant was accepted.
   *
   * THE GUARDS LIVE HERE, WITH THE STATE THEY READ
   * ------------------------------------------------
   * The phase, team and aliveness checks used to live on the MODE, in
   * `attemptPlant` — and the mode's method is gone. What was left here was the
   * phase check alone; the team and aliveness checks ended up in the LOCAL
   * controller's mouse handler, which means they were enforced on the machine
   * that clicked and on no other machine.
   *
   * The manager is where the state is: `attackers`, `defenders`,
   * `alivePlayers` and `eliminatedPlayers` are all its own. A rule that reads
   * them belongs here, and then it is the same rule for every player — and the
   * local controller stops being the place where the rules happen to live.
   */
  plantBomb(plantedBy: string, bombPosition: DriftBombPosition): boolean {
    if (this._state.phase !== 'action_phase') {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot plant outside action phase');
      return false;
    }
    if (this.getTeam(plantedBy) !== 'attacker') {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot plant — not an attacker:', plantedBy);
      return false;
    }
    if (!this.isPlayerAlive(plantedBy)) {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot plant — player is eliminated:', plantedBy);
      return false;
    }

    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'planting';
    this._state.maxPhaseSeconds = 0;
    this._state.bombPlantedAt = this._frameCounter;
    this._state.bombPlantedBy = plantedBy;
    this._state.bombPosition = { ...bombPosition };

    debugDriftBomb(
      `[DriftBombRoundManager] Bomb planted by ${plantedBy} at frame ${this._frameCounter}`
    );
    logEvent('drift_bomb', 'Bomb planted');
    return true;
  }

  /**
   * Transition bomb from PLANTING to DRIFTING.
   * Bomb will move for ~30 seconds along predetermined route.
   */
  startBombDrift(): void {
    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'drifting';
    this._state.maxPhaseSeconds = DEFAULT_DRIFT_SECONDS;
    this._state.driftingUntilFrame = this._frameCounter + Math.round(DEFAULT_DRIFT_SECONDS * 60);

    debugDriftBomb(`[DriftBombRoundManager] Bomb drifting started, will end at frame ${this._state.driftingUntilFrame}`);
    logEvent('drift_bomb', 'Bomb drifting started');
  }

  /**
   * Defender attaches tether and begins defusing.
   *
   * Returns whether the defuse was accepted. The guards are the same three the
   * plant has, and for the same reason: the state they read is here.
   */
  startDefuse(defusingBy: string): boolean {
    if (this._state.phase !== 'drifting' && this._state.phase !== 'action_phase') {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot defuse outside action/drifting phase');
      return false;
    }
    if (this.getTeam(defusingBy) !== 'defender') {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot defuse — not a defender:', defusingBy);
      return false;
    }
    if (!this.isPlayerAlive(defusingBy)) {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot defuse — player is eliminated:', defusingBy);
      return false;
    }

    this._phaseBeforeDefuse = this._state.phase;
    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'defusing';
    this._state.maxPhaseSeconds = DEFAULT_DEFUSE_SECONDS;
    this._state.defusingBy = defusingBy;
    this._state.defuseStartFrame = this._frameCounter;

    debugDriftBomb(`[DriftBombRoundManager] Defuse started by ${defusingBy}`);
    logEvent('drift_bomb', 'Defuse started');
    return true;
  }

  /**
   * The defuser gives up. The round returns to the phase the defuse interrupted.
   *
   * Returns whether a defuse was actually cancelled.
   *
   * The defuse could have started from `drifting` (the bomb is out and moving) or
   * from `action_phase` (the defender got to it first), and a cancel has to put
   * the round back where it was — not always into `drifting`, which would be
   * wrong for the second case. So the phase the defuse interrupted is
   * remembered when the defuse starts.
   */
  cancelDefuse(defuserId: string): boolean {
    if (this._state.phase !== 'defusing') {
      getEngineLogger().warn('DriftBombRoundManager', 'No active defuse to cancel');
      return false;
    }
    if (this._state.defusingBy !== defuserId) {
      getEngineLogger().warn('DriftBombRoundManager', 'Cannot cancel another player\'s defuse:', defuserId);
      return false;
    }
    this._state.phase = this._phaseBeforeDefuse;
    this._state.defusingBy = undefined;
    this._state.defuseStartFrame = undefined;
    this._state.maxPhaseSeconds = this._phaseBeforeDefuse === 'drifting'
      ? DEFAULT_DRIFT_SECONDS
      : DEFAULT_ACTION_PHASE_SECONDS;
    this._phaseStartFrame = this._frameCounter;

    debugDriftBomb(`[DriftBombRoundManager] Defuse cancelled by ${defuserId}`);
    logEvent('drift_bomb', 'Defuse cancelled');
    return true;
  }

  /**
   * Complete bomb defusal — defenders win the round.
   */
  completeBombDefusal(): void {
    if (!this._state.defusingBy) {
      getEngineLogger().warn('DriftBombRoundManager', 'No active defuser');
      return;
    }

    this._state.roundWinner = 'defenders';
    this._state.winReason = 'defenders_defused';
    this.endRound();

    debugDriftBomb(`[DriftBombRoundManager] Round ${this._state.roundNumber} won by DEFENDERS (bomb defused)`);
    logEvent('drift_bomb', 'Bomb defused');
  }

  /**
   * Detonate bomb — attackers win the round.
   */
  detonateBomb(): void {
    this._state.roundWinner = 'attackers';
    this._state.winReason = 'bomb_detonated';
    this.endRound();

    debugDriftBomb(`[DriftBombRoundManager] Round ${this._state.roundNumber} won by ATTACKERS (bomb detonated)`);
    logEvent('drift_bomb', 'Bomb detonated');
  }

  setBombPosition(bombPosition: DriftBombPosition): void {
    this._state.bombPosition = { ...bombPosition };
  }

  /**
   * Live bomb position accessor — returns the position last set via
   * `setBombPosition`, updated each frame while drifting. Detonation blast
   * damage should read this at detonation tick rather than a stored plant
   * coordinate, so the epicenter follows the bomb along its route.
   */
  getBombPosition(): DriftBombPosition | null {
    return this._state.bombPosition ? { ...this._state.bombPosition } : null;
  }

  /**
   * Mark a player as eliminated for this round.
   */
  eliminatePlayer(playerId: string): void {
    if (!this._state.alivePlayers.has(playerId)) {
      getEngineLogger().warn('DriftBombRoundManager', `Player ${playerId} already eliminated`);
      return;
    }

    const team = this._state.alivePlayers.get(playerId);
    this._state.alivePlayers.delete(playerId);
    this._state.eliminatedPlayers.add(playerId);

    if (team === 'attacker') {
      this._state.attackerScore.alive--;
      this._state.attackerScore.eliminated++;
    } else {
      this._state.defenderScore.alive--;
      this._state.defenderScore.eliminated++;
    }

    debugDriftBomb(`[DriftBombRoundManager] Player ${playerId} (${team}) eliminated`);
  }

  /**
   * Update per-frame — call this every game tick to advance timers.
   */
  update(deltaSeconds: number): void {
    this._frameCounter++;
    this._state.elapsedSeconds += deltaSeconds;

    const phaseElapsedSeconds = (this._frameCounter - this._phaseStartFrame) / 60; // Assuming 60 FPS

    // Check phase time limits
    if (
      this._state.phase === 'buy_phase' &&
      phaseElapsedSeconds >= DEFAULT_BUY_PHASE_SECONDS
    ) {
      this.enterActionPhase();
    } else if (
      this._state.phase === 'action_phase' &&
      phaseElapsedSeconds >= DEFAULT_ACTION_PHASE_SECONDS
    ) {
      // Time expired — defenders win if bomb not planted
      if (this._state.bombPlantedAt == null) {
        this._state.roundWinner = 'defenders';
        this._state.winReason = 'time_expired';
        this.endRound();
      }
    } else if (
      this._state.phase === 'drifting' &&
      this._state.driftingUntilFrame &&
      this._frameCounter >= this._state.driftingUntilFrame
    ) {
      // Drift ends — bomb detonates if not defused
      if (!this._state.roundWinner) {
        this.detonateBomb();
      }
    } else if (
      this._state.phase === 'defusing' &&
      this._state.defuseStartFrame &&
      (this._frameCounter - this._state.defuseStartFrame) / 60 >= DEFAULT_DEFUSE_SECONDS
    ) {
      // Defuse timer expires — bomb detonates
      if (!this._state.roundWinner) {
        this._state.roundWinner = 'attackers';
        this._state.winReason = 'bomb_detonated';
        this.endRound();
      }
    }

    // Check for team elimination
    if (
      this._state.attackerScore.alive === 0 &&
      this._state.phase !== 'round_end' &&
      this._state.bombPlantedAt == null
    ) {
      this._state.roundWinner = 'defenders';
      this._state.winReason = 'defenders_eliminated_all';
      this.endRound();
    }

    if (
      this._state.defenderScore.alive === 0 &&
      this._state.phase !== 'round_end' &&
      this._state.bombPlantedAt != null
    ) {
      this._state.roundWinner = 'attackers';
      this._state.winReason = 'attackers_defused_bomb';
      this.endRound();
    }
  }

  /**
   * End the current round — award economy, determine next round.
   */
  private endRound(): void {
    this._phaseStartFrame = this._frameCounter;
    this._state.phase = 'round_end';
    this._state.maxPhaseSeconds = DEFAULT_ROUND_END_SECONDS;

    if (this._state.roundWinner === 'attackers') {
      this._state.attackerScore.roundsWon++;
      // Award economy to attackers
      this._state.attackerScore.economy += 3200;
      // Penalty to defenders
      this._state.defenderScore.economy = Math.max(
        1400,
        this._state.defenderScore.economy - 800
      );
    } else {
      this._state.defenderScore.roundsWon++;
      // Award economy to defenders
      this._state.defenderScore.economy += 3200;
      // Penalty to attackers
      this._state.attackerScore.economy = Math.max(
        1400,
        this._state.attackerScore.economy - 800
      );
    }

    debugDriftBomb(
      `[DriftBombRoundManager] Round ${this._state.roundNumber} ended: ${this._state.roundWinner} won (${this._state.winReason})`
    );
    debugDriftBomb(
      `[DriftBombRoundManager] Score: Attackers ${this._state.attackerScore.roundsWon}, Defenders ${this._state.defenderScore.roundsWon}`
    );

    logEvent('drift_bomb', 'Round ended');
  }

  // ─── Queries ──────────────────────────────────────────────────────────

  getState(): DriftBombRoundState {
    // Return immutable snapshot
    return Object.freeze({
      ...this._state,
      bombPosition: this._state.bombPosition ? { ...this._state.bombPosition } : undefined,
      attackers: new Set(this._state.attackers),
      defenders: new Set(this._state.defenders),
      alivePlayers: new Map(this._state.alivePlayers),
      eliminatedPlayers: new Set(this._state.eliminatedPlayers),
    });
  }

  getPhase(): DriftBombRoundPhase {
    return this._state.phase;
  }

  getRoundStateTag(): 'PRE_ROUND' | 'ACTIVE' | 'BOMB_ARMED' | 'ROUND_END' {
    const phase = this._state.phase;
    if (phase === 'buy_phase' || phase === 'idle') return 'PRE_ROUND';
    if (phase === 'action_phase') return 'ACTIVE';
    if (phase === 'planting' || phase === 'drifting' || phase === 'defusing') return 'BOMB_ARMED';
    if (phase === 'round_end') return 'ROUND_END';
    return 'PRE_ROUND';
  }

  getRoundNumber(): number {
    return this._state.roundNumber;
  }

  getTeam(playerId: string): 'attacker' | 'defender' | null {
    if (this._state.attackers.has(playerId)) return 'attacker';
    if (this._state.defenders.has(playerId)) return 'defender';
    return null;
  }

  isPlayerAlive(playerId: string): boolean {
    return this._state.alivePlayers.has(playerId);
  }

  getAttackersAlive(): number {
    return this._state.attackerScore.alive;
  }

  getDefendersAlive(): number {
    return this._state.defenderScore.alive;
  }

  getPhaseTimeRemaining(): number {
    const elapsed = (this._frameCounter - this._phaseStartFrame) / 60;
    return Math.max(0, this._state.maxPhaseSeconds - elapsed);
  }

  getAttackerEconomy(): number {
    return this._state.attackerScore.economy - this._state.attackerScore.spent;
  }

  getDefenderEconomy(): number {
    return this._state.defenderScore.economy - this._state.defenderScore.spent;
  }

  isBombPlanted(): boolean {
    return this._state.bombPlantedAt != null;
  }

  isBombDrifting(): boolean {
    return this._state.phase === 'drifting';
  }

  isDefusingActive(): boolean {
    return this._state.phase === 'defusing';
  }

  getDefuser(): string | null {
    return this._state.defusingBy ?? null;
  }

  getFrameCounter(): number {
    return this._frameCounter;
  }

  /**
   * Record credits spent by a team. Reduces `getAttackerEconomy()` /
   * `getDefenderEconomy()` accordingly. Called when a player buys
   * equipment during the buy phase.
   */
  spendCredits(team: 'attackers' | 'defenders', amount: number): void {
    if (team === 'attackers') {
      this._state.attackerScore.spent += amount;
    } else {
      this._state.defenderScore.spent += amount;
    }
    debugDriftBomb(
      `[DriftBombRoundManager] ${team} spent $${amount} (total spent: ${
        team === 'attackers' ? this._state.attackerScore.spent : this._state.defenderScore.spent
      })`,
    );
  }

  /**
   * Override team assignments for local/solo play (team-select UI).
   * Replaces the attackers and defenders sets directly.
   */
  reassignTeams(attackers: Set<string>, defenders: Set<string>): void {
    this._state.attackers = new Set(attackers);
    this._state.defenders = new Set(defenders);
    this._state.attackerScore.alive = attackers.size;
    this._state.defenderScore.alive = defenders.size;
  }
}
