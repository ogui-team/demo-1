// File: client/src/2-gameplay/mode/GameModeOrchestrator.ts
// Phase 5 — Game Mode Rules Manager.
//
// Game mode rules: Overworld Sandbox (RP/Trade), Hardcore Permadeath Arena,
// Daily Seed Challenge (Leaderboard Race), and PvP Zone Flagging.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and game state.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { WorldSeedGenerator } from '@engine/1-kernel/procedural/WorldSeedGenerator';

export type GameModeId = string;
export type GameModeType = 'sandbox' | 'hardcore' | 'daily_challenge' | 'pvp_zone';

export interface GameModeRuleSet {
  readonly id: GameModeId;
  readonly type: GameModeType;
  readonly name: string;
  readonly description: string;
  /** Permadeath: character is deleted on death. Default false. */
  readonly permadeath: boolean;
  /** PvP enabled in world zones. Default false. */
  readonly pvpEnabled: boolean;
  /** Trading enabled. Default true. */
  readonly tradingEnabled: boolean;
  /** Daily seed for challenge mode. */
  readonly dailySeed?: number;
  /** Leaderboard metric. Default 'score'. */
  readonly leaderboardMetric: 'score' | 'time' | 'kills' | 'depth';
}

export interface GameModeState {
  readonly modeId: GameModeId;
  active: boolean;
  startedAt: number | null;
  score: number;
  kills: number;
  depth: number;
  timeMs: number;
  deaths: number;
  hardcoreCharacterDeleted: boolean;
}

export interface DailyChallengeResult {
  readonly modeId: GameModeId;
  readonly seed: number;
  readonly playerScore: number;
  readonly rank: number | null;
  readonly totalParticipants: number;
}

export interface PvPZone {
  readonly id: string;
  readonly name: string;
  readonly centre: { x: number; y: number; z: number };
  readonly radius: number;
  active: boolean;
}

export interface GameModeOrchestratorOptions {
  /** Default mode id. Default 'sandbox'. */
  readonly defaultModeId: GameModeId;
  /** Daily challenge seed (derived from date). Default derived from now. */
  readonly dailySeed?: number;
}

export class GameModeOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly options: Required<GameModeOrchestratorOptions>;
  private readonly worldSeed: WorldSeedGenerator;
  private readonly modeSets = new Map<GameModeId, GameModeRuleSet>();
  private readonly modeStates = new Map<GameModeId, GameModeState>();
  private readonly pvpZones = new Map<string, PvPZone>();
  private activeModeId: GameModeId | null = null;
  private dailyChallengeScores = new Map<string, number>(); // playerId -> score

  constructor(options: Partial<GameModeOrchestratorOptions>, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.options = { ...{ defaultModeId: 'sandbox', dailySeed: Date.now() }, ...options };
    this.worldSeed = new WorldSeedGenerator(this.options.dailySeed);

    // Register default mode sets.
    this.registerModeSet({
      id: 'sandbox',
      type: 'sandbox',
      name: 'Overworld Sandbox',
      description: 'RP/Trade focused overworld with trading and stalls.',
      permadeath: false,
      pvpEnabled: false,
      tradingEnabled: true,
      leaderboardMetric: 'score',
    });
    this.registerModeSet({
      id: 'hardcore',
      type: 'hardcore',
      name: 'Hardcore Permadeath Arena',
      description: 'Permadeath enabled; character deleted on death.',
      permadeath: true,
      pvpEnabled: true,
      tradingEnabled: false,
      leaderboardMetric: 'depth',
    });
    this.registerModeSet({
      id: 'daily_challenge',
      type: 'daily_challenge',
      name: 'Daily Seed Challenge',
      description: 'Daily seed leaderboard race.',
      permadeath: false,
      pvpEnabled: false,
      tradingEnabled: false,
      dailySeed: this.options.dailySeed,
      leaderboardMetric: 'score',
    });
    this.registerModeSet({
      id: 'pvp_zone',
      type: 'pvp_zone',
      name: 'PvP Zone Flagging',
      description: 'PvP enabled in flagged zones.',
      permadeath: false,
      pvpEnabled: true,
      tradingEnabled: true,
      leaderboardMetric: 'kills',
    });

    this.activeModeId = this.options.defaultModeId;
    this.modeStates.get(this.activeModeId)!.active = true;
    this.modeStates.get(this.activeModeId)!.startedAt = Date.now();
  }

  /** Subscribe to mode events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a mode event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Get a mode rule set. */
  getModeSet(modeId: GameModeId): GameModeRuleSet | null {
    return this.modeSets.get(modeId) ?? null;
  }

  /** All mode rule sets. */
  get allModeSets(): ReadonlyArray<GameModeRuleSet> {
    return [...this.modeSets.values()];
  }

  /** Register a mode rule set. */
  registerModeSet(def: GameModeRuleSet): void {
    this.modeSets.set(def.id, def);
    this.modeStates.set(def.id, {
      modeId: def.id,
      active: false,
      startedAt: null,
      score: 0,
      kills: 0,
      depth: 0,
      timeMs: 0,
      deaths: 0,
      hardcoreCharacterDeleted: false,
    });
    this.emit('mode_registered', { modeId: def.id, type: def.type, name: def.name });
  }

  /** Get active mode id. */
  get activeMode(): GameModeId | null {
    return this.activeModeId;
  }

  /** Get active mode rule set. */
  get activeModeSet(): GameModeRuleSet | null {
    if (!this.activeModeId) return null;
    return this.modeSets.get(this.activeModeId) ?? null;
  }

  /** Get active mode state. */
  get activeModeState(): GameModeState | null {
    if (!this.activeModeId) return null;
    return this.modeStates.get(this.activeModeId) ?? null;
  }

  /** Get mode state. */
  getModeState(modeId: GameModeId): GameModeState | null {
    return this.modeStates.get(modeId) ?? null;
  }

  /** Switch active mode. */
  switchMode(modeId: GameModeId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const def = this.modeSets.get(modeId);
    if (!def) return { ok: false, reason: 'mode_not_found' };
    if (this.activeModeId === modeId) return { ok: false, reason: 'already_active' };

    const prevId = this.activeModeId;
    if (prevId) {
      const prevState = this.modeStates.get(prevId);
      if (prevState) {
        prevState.active = false;
      }
    }

    this.activeModeId = modeId;
    const state = this.modeStates.get(modeId);
    if (state) {
      state.active = true;
      state.startedAt = nowMs;
    }

    this.emit('mode_switched', { from: prevId, to: modeId, at: nowMs });
    return { ok: true };
  }

  /** Record a kill for the active mode. */
  recordKill(victimId: string, nowMs: number): void {
    const state = this.activeModeState;
    if (!state) return;
    state.kills += 1;
    if (state.score !== undefined) {
      state.score += 10;
    }
    this.emit('kill_recorded', { modeId: this.activeModeId, victimId, at: nowMs });
  }

  /** Record a death for the active mode. */
  recordDeath(nowMs: number): void {
    const state = this.activeModeState;
    if (!state) return;
    state.deaths += 1;
    if (state.modeId === 'hardcore') {
      state.hardcoreCharacterDeleted = true;
      this.emit('hardcore_permadeath', { modeId: state.modeId, at: nowMs });
    }
    this.emit('death_recorded', { modeId: this.activeModeId, at: nowMs });
  }

  /** Add score for the active mode. */
  addScore(points: number): void {
    const state = this.activeModeState;
    if (!state) return;
    state.score += points;
    this.emit('score_added', { modeId: this.activeModeId, points, total: state.score });
  }

  /** Set depth for the active mode. */
  setDepth(depth: number): void {
    const state = this.activeModeState;
    if (!state) return;
    state.depth = depth;
    if (state.score !== undefined) {
      state.score += depth * 5;
    }
    this.emit('depth_reached', { modeId: this.activeModeId, depth });
  }

  /** Add time played for the active mode. */
  addTimePlayed(ms: number): void {
    const state = this.activeModeState;
    if (!state) return;
    state.timeMs += ms;
  }

  /** Register a PvP zone. */
  registerPvPZone(zone: PvPZone): void {
    this.pvpZones.set(zone.id, zone);
    this.emit('pvp_zone_registered', { zoneId: zone.id, name: zone.name, active: zone.active });
  }

  /** Get a PvP zone. */
  getPvPZone(zoneId: string): PvPZone | null {
    return this.pvpZones.get(zoneId) ?? null;
  }

  /** All PvP zones. */
  get allPvPZones(): ReadonlyArray<PvPZone> {
    return [...this.pvpZones.values()];
  }

  /** Check if a position is inside a PvP zone. */
  isPositionInPvPZone(x: number, z: number): PvPZone | null {
    for (const zone of this.pvpZones.values()) {
      if (!zone.active) continue;
      const dx = x - zone.centre.x;
      const dz = z - zone.centre.z;
      if (dx * dx + dz * dz <= zone.radius * zone.radius) {
        return zone;
      }
    }
    return null;
  }

  /** Enable/disable a PvP zone. */
  setPvPZoneActive(zoneId: string, active: boolean): boolean {
    const zone = this.pvpZones.get(zoneId);
    if (!zone) return false;
    // PvPZone is readonly; create updated copy.
    const updated: PvPZone = { ...zone, active };
    this.pvpZones.set(zoneId, updated);
    this.emit('pvp_zone_toggled', { zoneId, active });
    return true;
  }

  /** Record a daily challenge score for a player. */
  recordDailyChallengeScore(playerId: string, score: number): void {
    this.dailyChallengeScores.set(playerId, score);
    this.emit('daily_challenge_score_recorded', { playerId, score, modeId: this.activeModeId });
  }

  /** Get daily challenge results (sorted by score desc). */
  getDailyChallengeResults(): DailyChallengeResult[] {
    const modeId = this.activeModeId;
    if (!modeId) return [];

    const sorted = [...this.dailyChallengeScores.entries()]
      .sort((a, b) => b[1] - a[1]);

    const results: DailyChallengeResult[] = sorted.map(([playerId, score], idx) => ({
      modeId,
      seed: this.options.dailySeed,
      playerScore: score,
      rank: idx + 1,
      totalParticipants: sorted.length,
    }));

    return results;
  }

  /** Get my daily challenge rank. */
  getMyDailyChallengeRank(playerId: string): number | null {
    const results = this.getDailyChallengeResults();
    const idx = results.findIndex((r) => r.playerScore === this.dailyChallengeScores.get(playerId));
    return idx >= 0 ? idx + 1 : null;
  }

  /** Generate a daily seed from a date. */
  static generateDailySeed(date: Date = new Date()): number {
    const y = date.getFullYear();
    const m = date.getMonth() + 1;
    const d = date.getDate();
    return y * 10000 + m * 100 + d;
  }

  /** Get all mode states. */
  get allModeStates(): ReadonlyArray<GameModeState> {
    return [...this.modeStates.values()];
  }

  /** Clear all modes. */
  clear(): void {
    this.modeSets.clear();
    this.modeStates.clear();
    this.pvpZones.clear();
    this.dailyChallengeScores.clear();
    this.activeModeId = null;
  }
}
