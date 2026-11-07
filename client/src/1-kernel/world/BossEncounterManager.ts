// File: client/src/1-kernel/world/BossEncounterManager.ts
// Phase 3 & 4 — Boss Arena & Event Encounter Manager.
//
// Boss arena lifecycle: Fog-Gate lockdown triggers, multi-phase boss state
// transitions (Phase 1 Normal → Phase 2 Enrage at 50% HP), arena event
// dispatching (minion wave spawns, environmental hazard triggers: Lava Pools /
// Falling Rocks), and victory chest spawning upon defeat.
//
// Pure data; no render/DOM/three.js imports. Deterministic: all HP values and
// timestamps are caller-supplied, no Math.random, no wall-clock.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/public-api';

export type BossPhase = 1 | 2 | 3;
export type BossState = 'idle' | 'engaged' | 'phase_transition' | 'defeated' | 'victory';
export type HazardType = 'lava_pool' | 'falling_rocks' | 'none';

export interface BossPhaseConfig {
  readonly phase: BossPhase;
  /** HP threshold (0..1) at which this phase begins. 1.0 = start. */
  readonly hpThreshold: number;
  readonly minionWaveCount: number;
  readonly minionWaveIntervalMs: number;
  readonly hazardType: HazardType;
  readonly hazardIntervalMs: number;
  readonly damageMultiplier: number;
  readonly moveSpeedMultiplier: number;
}

export interface BossEncounterConfig {
  readonly encounterId: string;
  readonly bossEntityId: string;
  readonly arenaCenter: { readonly x: number; readonly y: number; readonly z: number };
  readonly arenaRadius: number;
  readonly bossMaxHp: number;
  readonly phases: ReadonlyArray<BossPhaseConfig>;
  readonly fogGateEntityId?: string;
  readonly victoryChestEntityId?: string;
  /** Minion template id to spawn. */
  readonly minionTemplateId?: string;
  /** Key item id required to open fog gate (optional). */
  readonly gateKeyItemId?: string;
}

export interface BossEncounterSnapshot {
  readonly encounterId: string;
  readonly state: BossState;
  readonly currentPhase: BossPhase;
  readonly bossHp: number;
  readonly bossMaxHp: number;
  readonly phaseStartHp: number;
  readonly fogGateLocked: boolean;
  readonly minionWavesSpawned: number;
  readonly hazardsActive: ReadonlyArray<string>;
  readonly victoryChestSpawned: boolean;
  readonly lastUpdatedAt: number;
}

export interface EncounterEvent {
  readonly type:
    | 'encounter_started'
    | 'fog_gate_locked'
    | 'fog_gate_unlocked'
    | 'phase_transition_started'
    | 'phase_transition_completed'
    | 'minion_wave_spawned'
    | 'hazard_triggered'
    | 'hazard_cleared'
    | 'boss_defeated'
    | 'victory_chest_spawned'
    | 'player_left_arena';
  readonly encounterId: string;
  readonly phase?: BossPhase;
  readonly hazardType?: HazardType;
  readonly waveNumber?: number;
  readonly at: number;
}

export interface ArenaPosition {
  readonly x: number;
  readonly z: number;
}

export class BossEncounterManager {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly config: BossEncounterConfig;
  private state: BossState = 'idle';
  private currentPhase: BossPhase = 1;
  private bossHp: number;
  private readonly bossMaxHp: number;
  private phaseStartHp: number;
  private _fogGateLocked = false;
  private minionWavesSpawned = 0;
  private readonly hazardsActive = new Set<string>();
  private _victoryChestSpawned = false;
  private lastUpdatedAt = 0;
  private nextEventId = 0;
  private readonly pendingEvents: EncounterEvent[] = [];
  private playerInsideArena = false;
  private lastMinionWaveAt = -Infinity;
  private lastHazardAt = -Infinity;

  constructor(config: BossEncounterConfig, eventBus?: EventBus<Record<string, unknown>>) {
    this.config = config;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.bossMaxHp = config.bossMaxHp;
    this.bossHp = config.bossMaxHp;
    this.phaseStartHp = config.bossMaxHp;
    this.currentPhase = config.phases[0]?.phase ?? 1;
  }

  /** Subscribe to encounter events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Encounter id. */
  get encounterId(): string {
    return this.config.encounterId;
  }

  /** Current encounter state. */
  get encounterState(): BossState {
    return this.state;
  }

  /** Current boss phase. */
  get phase(): BossPhase {
    return this.currentPhase;
  }

  /** Current boss HP. */
  get hp(): number {
    return this.bossHp;
  }

  /** Boss max HP. */
  get maxHp(): number {
    return this.bossMaxHp;
  }

  /** HP fraction 0..1. */
  get hpFraction(): number {
    return this.bossMaxHp <= 0 ? 0 : this.bossHp / this.bossMaxHp;
  }

  /** Whether the fog gate is locked. */
  get fogGateLocked(): boolean {
    return this._fogGateLocked;
  }

  /** Number of minion waves spawned. */
  get minionWavesSpawnedCount(): number {
    return this.minionWavesSpawned;
  }

  /** Active hazard ids. */
  get activeHazards(): ReadonlyArray<string> {
    return [...this.hazardsActive];
  }

  /** Whether the victory chest has spawned. */
  get victoryChestSpawned(): boolean {
    return this._victoryChestSpawned;
  }

  /** Whether the player is inside the arena. */
  get playerInside(): boolean {
    return this.playerInsideArena;
  }

  /** Full snapshot. */
  get snapshot(): BossEncounterSnapshot {
    return {
      encounterId: this.config.encounterId,
      state: this.state,
      currentPhase: this.currentPhase,
      bossHp: this.bossHp,
      bossMaxHp: this.bossMaxHp,
      phaseStartHp: this.phaseStartHp,
      fogGateLocked: this._fogGateLocked,
      minionWavesSpawned: this.minionWavesSpawned,
      hazardsActive: [...this.hazardsActive],
      victoryChestSpawned: this._victoryChestSpawned,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  /** Pending event count. */
  get pendingEventCount(): number {
    return this.pendingEvents.length;
  }

  /**
   * Call each frame with nowMs and player arena position. Processes phase
   * transitions, minion waves, hazards, and fog-gate state. Returns pending
   * events.
   */
  update(nowMs: number, playerPos?: ArenaPosition | null): EncounterEvent[] {
    this.pendingEvents.length = 0;
    this.lastUpdatedAt = nowMs;

    if (this.state === 'idle') {
      if (playerPos && this.isInsideArena(playerPos)) {
        this.playerInsideArena = true;
        this.startEncounter(nowMs);
      }
    } else if (this.state === 'engaged' || this.state === 'phase_transition') {
      if (playerPos) {
        this.playerInsideArena = this.isInsideArena(playerPos);
        if (!this.playerInsideArena) {
          this.pushEvent('player_left_arena', undefined, undefined, nowMs);
        }
      }

      this.checkPhaseTransition(nowMs);
      this.spawnMinionWaves(nowMs);
      this.triggerHazards(nowMs);

      if (this.bossHp <= 0) {
        this.defeatBoss(nowMs);
      }
    }

    const events = [...this.pendingEvents];
    this.pendingEvents.length = 0;
    return events;
  }

  /**
   * Apply damage to the boss. Returns true when HP changed. Caller supplies
   * damage amount and source.
   */
  applyDamage(amount: number, nowMs: number): boolean {
    if (this.state !== 'engaged' && this.state !== 'phase_transition') return false;
    const prev = this.bossHp;
    this.bossHp = Math.max(0, this.bossHp - amount);
    return this.bossHp !== prev;
  }

  /** Heal the boss (e.g. phase transition regen). Returns true when HP changed. */
  heal(amount: number): boolean {
    if (this.state === 'defeated' || this.state === 'victory') return false;
    const prev = this.bossHp;
    this.bossHp = Math.min(this.bossMaxHp, this.bossHp + amount);
    return this.bossHp !== prev;
  }

  /** Manually start the encounter (e.g. via quest trigger). */
  startEncounter(nowMs: number): void {
    if (this.state !== 'idle') return;
    this.state = 'engaged';
    this._fogGateLocked = true;
    this.currentPhase = this.config.phases[0]?.phase ?? 1;
    this.phaseStartHp = this.bossHp;
    this.lastMinionWaveAt = nowMs;
    this.lastHazardAt = nowMs;
    this.pushEvent('encounter_started', this.currentPhase, undefined, nowMs);
    this.pushEvent('fog_gate_locked', undefined, undefined, nowMs);
  }

  /** Unlock the fog gate (e.g. after quest key acquired). */
  unlockFogGate(nowMs: number): boolean {
    if (!this._fogGateLocked) return false;
    this._fogGateLocked = false;
    this.pushEvent('fog_gate_unlocked', undefined, undefined, nowMs);
    return true;
  }

  /** Force a phase transition now. */
  forcePhaseTransition(phase: BossPhase, nowMs: number): boolean {
    if (this.state === 'defeated' || this.state === 'victory') return false;
    const cfg = this.config.phases.find((p) => p.phase === phase);
    if (!cfg) return false;
    this.beginPhaseTransition(cfg, nowMs);
    return true;
  }

  /** Spawn a victory chest manually. */
  spawnVictoryChest(nowMs: number): boolean {
    if (this.state !== 'defeated') return false;
    if (this._victoryChestSpawned) return false;
    this._victoryChestSpawned = true;
    this.pushEvent('victory_chest_spawned', undefined, undefined, nowMs);
    return true;
  }

  /** Register an active hazard id (e.g. from hazard system). */
  registerHazard(hazardId: string, hazardType: HazardType): void {
    this.hazardsActive.add(hazardId);
  }

  /** Clear a hazard at the given time. */
  clearHazard(hazardId: string, nowMs: number): void {
    this.hazardsActive.delete(hazardId);
    this.pushEvent('hazard_cleared', undefined, hazardTypeById(this.config, hazardId), nowMs);
  }

  /** Drain pending events. */
  takeEvents(): EncounterEvent[] {
    const events = [...this.pendingEvents];
    this.pendingEvents.length = 0;
    return events;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private isInsideArena(pos: ArenaPosition): boolean {
    const dx = pos.x - this.config.arenaCenter.x;
    const dz = pos.z - this.config.arenaCenter.z;
    return dx * dx + dz * dz <= this.config.arenaRadius * this.config.arenaRadius;
  }

  private startEncounterLocked(nowMs: number): void {
    this.state = 'engaged';
    this._fogGateLocked = true;
    this.currentPhase = this.config.phases[0]?.phase ?? 1;
    this.phaseStartHp = this.bossHp;
    this.lastMinionWaveAt = nowMs;
    this.lastHazardAt = nowMs;
    this.playerInsideArena = true;
    this.pushEvent('encounter_started', this.currentPhase, undefined, nowMs);
    this.pushEvent('fog_gate_locked', undefined, undefined, nowMs);
  }

  private checkPhaseTransition(nowMs: number): void {
    const cfg = this.phaseConfig(this.currentPhase);
    if (!cfg) return;

    // Find the next phase whose threshold we've crossed.
    let nextPhase: BossPhaseConfig | null = null;
    for (const p of this.config.phases) {
      if (p.phase <= this.currentPhase) continue;
      if (this.hpFraction <= p.hpThreshold) {
        nextPhase = p;
        break;
      }
    }

    if (nextPhase) {
      this.beginPhaseTransition(nextPhase, nowMs);
    }
  }

  private beginPhaseTransition(cfg: BossPhaseConfig, nowMs: number): void {
    this.state = 'phase_transition';
    this.currentPhase = cfg.phase;
    this.phaseStartHp = this.bossHp;
    this.lastMinionWaveAt = nowMs;
    this.lastHazardAt = nowMs;
    this.pushEvent('phase_transition_started', cfg.phase, undefined, nowMs);

    // Auto-complete transition immediately (no animation timing in this layer).
    this.completePhaseTransition(nowMs);
  }

  private completePhaseTransition(nowMs: number): void {
    this.state = 'engaged';
    this.pushEvent('phase_transition_completed', this.currentPhase, undefined, nowMs);
  }

  private phaseConfig(phase: BossPhase): BossPhaseConfig | undefined {
    return this.config.phases.find((p) => p.phase === phase);
  }

  private spawnMinionWaves(nowMs: number): void {
    const cfg = this.phaseConfig(this.currentPhase);
    if (!cfg || !this.config.minionTemplateId) return;
    if (this.minionWavesSpawned >= cfg.minionWaveCount) return;
    if (nowMs - this.lastMinionWaveAt < cfg.minionWaveIntervalMs) return;

    this.minionWavesSpawned += 1;
    this.lastMinionWaveAt = nowMs;
    this.pushEvent('minion_wave_spawned', this.currentPhase, undefined, nowMs, this.minionWavesSpawned);
  }

  private triggerHazards(nowMs: number): void {
    const cfg = this.phaseConfig(this.currentPhase);
    if (!cfg || cfg.hazardType === 'none') return;
    if (nowMs - this.lastHazardAt < cfg.hazardIntervalMs) return;

    const hazardId = `hazard_${this.config.encounterId}_${nowMs}`;
    this.hazardsActive.add(hazardId);
    this.lastHazardAt = nowMs;
    this.pushEvent('hazard_triggered', this.currentPhase, cfg.hazardType, nowMs);
  }

  private defeatBoss(nowMs: number): void {
    this.state = 'defeated';
    this._fogGateLocked = false;
    this.pushEvent('boss_defeated', this.currentPhase, undefined, nowMs);
  }

  private pushEvent(
    type: EncounterEvent['type'],
    phase: BossPhase | undefined,
    hazardType: HazardType | undefined,
    at: number,
    waveNumber?: number,
  ): void {
    this.pendingEvents.push({
      type,
      encounterId: this.config.encounterId,
      phase,
      hazardType,
      waveNumber,
      at,
    });
  }
}

/** Build a default three-phase boss config. */
export function makeDefaultBossConfig(encounterId: string, bossEntityId: string): BossEncounterConfig {
  return {
    encounterId,
    bossEntityId,
    arenaCenter: { x: 0, y: 0, z: 0 },
    arenaRadius: 15,
    bossMaxHp: 1000,
    phases: [
      { phase: 1, hpThreshold: 1.0, minionWaveCount: 2, minionWaveIntervalMs: 30000, hazardType: 'none', hazardIntervalMs: 0, damageMultiplier: 1.0, moveSpeedMultiplier: 1.0 },
      { phase: 2, hpThreshold: 0.5, minionWaveCount: 4, minionWaveIntervalMs: 20000, hazardType: 'lava_pool', hazardIntervalMs: 15000, damageMultiplier: 1.5, moveSpeedMultiplier: 1.2 },
      { phase: 3, hpThreshold: 0.25, minionWaveCount: 6, minionWaveIntervalMs: 15000, hazardType: 'falling_rocks', hazardIntervalMs: 10000, damageMultiplier: 2.0, moveSpeedMultiplier: 1.5 },
    ],
  };
}

function hazardTypeById(_config: BossEncounterConfig, _hazardId: string): HazardType {
  return 'none';
}
