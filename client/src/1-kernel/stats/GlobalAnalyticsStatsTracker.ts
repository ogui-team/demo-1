// File: client/src/1-kernel/stats/GlobalAnalyticsStatsTracker.ts
// Phase 3 & 4 — Analytics / DPS Meter & Stats Tracker.
//
// Character & Account telemetry: Real-time DPS meter calculation, Total Damage
// Taken, Gold Earned, Death Log, and Combat Performance Analytics.
//
// Pure data; deterministic given caller-supplied combat events and timestamps.
// No Math.random, no wall-clock, no DOM.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type StatCategory =
  | 'damage_dealt'
  | 'damage_taken'
  | 'healing_done'
  | 'gold_earned'
  | 'gold_spent'
  | 'deaths'
  | 'kills'
  | 'boss_kills'
  | 'dungeon_completions'
  | 'skill_uses'
  | 'damage_by_element';

export type ElementalType = 'fire' | 'cold' | 'lightning' | 'poison' | 'none';

export interface CombatEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly attackerId: string;
  readonly targetId: string;
  readonly damage: number;
  readonly isCrit: boolean;
  readonly elementalType: ElementalType;
  readonly hitLocation?: 'head' | 'torso' | 'limb';
  readonly skillId?: string;
  readonly overkill: number;
}

export interface HealEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly healerId: string;
  readonly targetId: string;
  readonly amount: number;
  readonly skillId?: string;
}

export interface DeathEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly victimId: string;
  readonly killerId?: string;
  readonly zone?: string;
  readonly damageTaken: number;
}

export interface GoldEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly playerId: string;
  readonly amount: number;
  readonly source: 'loot' | 'quest' | 'vendor_sell' | 'auction' | 'trade' | 'gamble' | 'repair';
}

export interface SkillUseEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly playerId: string;
  readonly skillId: string;
  readonly manaCost: number;
}

export interface DungeonCompletionEvent {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly playerId: string;
  readonly dungeonId: string;
  readonly timeMs: number;
  readonly deaths: number;
}

export interface DPSWindow {
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly dps: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly critCount: number;
  readonly hitCount: number;
}

export interface CombatPerformance {
  readonly playerId: string;
  readonly timeWindowMs: number;
  readonly dps: number;
  readonly hps: number;
  readonly totalDamageDealt: number;
  readonly totalDamageTaken: number;
  readonly totalHealingDone: number;
  readonly critRate: number;
  readonly overkillTotal: number;
  readonly deathCount: number;
  readonly goldEarned: number;
}

export interface DeathLogEntry {
  readonly victimId: string;
  readonly killerId?: string;
  readonly zone?: string;
  readonly damageTaken: number;
  readonly timestampMs: number;
}

export interface StatTrackerOptions {
  /** DPS meter window in ms. Default 10000 (10s). */
  readonly dpsWindowMs?: number;
  /** Max combat events to keep in memory. Default 5000. */
  readonly maxCombatEvents?: number;
  /** Max death log entries. Default 100. */
  readonly maxDeathLog?: number;
}

const DEFAULT_OPTIONS: Required<StatTrackerOptions> = {
  dpsWindowMs: 10000,
  maxCombatEvents: 5000,
  maxDeathLog: 100,
};

export class GlobalAnalyticsStatsTracker {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<StatTrackerOptions>;
  private readonly combatEvents = new Map<string, CombatEvent[]>();
  private readonly healEvents = new Map<string, HealEvent[]>();
  private readonly deathLog = new Map<string, DeathEvent[]>();
  private readonly goldEvents = new Map<string, GoldEvent[]>();
  private readonly skillUses = new Map<string, SkillUseEvent[]>();
  private readonly dungeonCompletions = new Map<string, DungeonCompletionEvent[]>();
  private readonly elementalDamage = new Map<string, Map<ElementalType, number>>();
  private eventCounter = 0;

  constructor(options: Partial<StatTrackerOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to stats events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a stats event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  // ─── Combat Events ──────────────────────────────────────────────────

  /** Record a damage dealt event. */
  recordDamage(event: Omit<CombatEvent, 'eventId'>, nowMs: number): CombatEvent {
    const id = `combat_${this.eventCounter++}`;
    const ce: CombatEvent = { ...event, eventId: id, timestampMs: nowMs };
    const byAttacker = this.combatEvents.get(ce.attackerId) ?? [];
    byAttacker.push(ce);
    if (byAttacker.length > this.opts.maxCombatEvents) byAttacker.shift();
    this.combatEvents.set(ce.attackerId, byAttacker);

    // Track target's damage taken.
    const byTarget = this.combatEvents.get(ce.targetId) ?? [];
    const taken: CombatEvent = { ...ce, attackerId: ce.attackerId };
    byTarget.push(taken);
    if (byTarget.length > this.opts.maxCombatEvents) byTarget.shift();
    this.combatEvents.set(ce.targetId, byTarget);

    // Elemental damage tally.
    if (ce.elementalType !== 'none') {
      const elemMap = this.elementalDamage.get(ce.attackerId) ?? new Map<ElementalType, number>();
      elemMap.set(ce.elementalType, (elemMap.get(ce.elementalType) ?? 0) + ce.damage);
      this.elementalDamage.set(ce.attackerId, elemMap);
    }

    this.emit('damage_dealt', { eventId: id, attackerId: ce.attackerId, targetId: ce.targetId, damage: ce.damage, at: nowMs });
    return ce;
  }

  /** Record a heal event. */
  recordHeal(event: Omit<HealEvent, 'eventId'>, nowMs: number): HealEvent {
    const id = `heal_${this.eventCounter++}`;
    const he: HealEvent = { ...event, eventId: id, timestampMs: nowMs };
    const byHealer = this.healEvents.get(he.healerId) ?? [];
    byHealer.push(he);
    if (byHealer.length > this.opts.maxCombatEvents) byHealer.shift();
    this.healEvents.set(he.healerId, byHealer);
    this.emit('healing_done', { eventId: id, healerId: he.healerId, targetId: he.targetId, amount: he.amount, at: nowMs });
    return he;
  }

  /** Record a death event. */
  recordDeath(event: Omit<DeathEvent, 'eventId'>, nowMs: number): DeathEvent {
    const id = `death_${this.eventCounter++}`;
    const de: DeathEvent = { ...event, eventId: id, timestampMs: nowMs };
    const log = this.deathLog.get(de.victimId) ?? [];
    log.push(de);
    if (log.length > this.opts.maxDeathLog) log.shift();
    this.deathLog.set(de.victimId, log);
    this.emit('player_death', { eventId: id, victimId: de.victimId, killerId: de.killerId, zone: de.zone, at: nowMs });
    return de;
  }

  /** Record a gold event. */
  recordGold(event: Omit<GoldEvent, 'eventId'>, nowMs: number): GoldEvent {
    const id = `gold_${this.eventCounter++}`;
    const ge: GoldEvent = { ...event, eventId: id, timestampMs: nowMs };
    const byPlayer = this.goldEvents.get(ge.playerId) ?? [];
    byPlayer.push(ge);
    this.goldEvents.set(ge.playerId, byPlayer);
    this.emit('gold_earned', { eventId: id, playerId: ge.playerId, amount: ge.amount, source: ge.source, at: nowMs });
    return ge;
  }

  /** Record a skill use. */
  recordSkillUse(event: Omit<SkillUseEvent, 'eventId'>, nowMs: number): SkillUseEvent {
    const id = `skill_${this.eventCounter++}`;
    const se: SkillUseEvent = { ...event, eventId: id, timestampMs: nowMs };
    const byPlayer = this.skillUses.get(se.playerId) ?? [];
    byPlayer.push(se);
    this.skillUses.set(se.playerId, byPlayer);
    this.emit('skill_used', { eventId: id, playerId: se.playerId, skillId: se.skillId, at: nowMs });
    return se;
  }

  /** Record a dungeon completion. */
  recordDungeonCompletion(event: Omit<DungeonCompletionEvent, 'eventId'>, nowMs: number): DungeonCompletionEvent {
    const id = `dungeon_${this.eventCounter++}`;
    const dc: DungeonCompletionEvent = { ...event, eventId: id, timestampMs: nowMs };
    const byPlayer = this.dungeonCompletions.get(dc.playerId) ?? [];
    byPlayer.push(dc);
    this.dungeonCompletions.set(dc.playerId, byPlayer);
    this.emit('dungeon_completed', { eventId: id, playerId: dc.playerId, dungeonId: dc.dungeonId, timeMs: dc.timeMs, at: nowMs });
    return dc;
  }

  // ─── DPS Meter ──────────────────────────────────────────────────────

  /**
   * Compute DPS for a player over a sliding window ending at `nowMs`.
   * Returns the DPS window and aggregate combat performance.
   */
  computeDPS(playerId: string, nowMs: number): DPSWindow {
    const windowStartMs = nowMs - this.opts.dpsWindowMs;
    const events = (this.combatEvents.get(playerId) ?? []).filter((e) => e.timestampMs >= windowStartMs && e.timestampMs <= nowMs);
    const damageDealt = events.reduce((sum, e) => sum + e.damage, 0);
    const damageTaken = events.reduce((sum, e) => sum + e.damage, 0);
    const critCount = events.filter((e) => e.isCrit).length;
    const hitCount = events.length;
    const dps = this.opts.dpsWindowMs > 0 ? damageDealt / (this.opts.dpsWindowMs / 1000) : 0;
    return {
      windowStartMs,
      windowEndMs: nowMs,
      dps,
      damageDealt,
      damageTaken,
      critCount,
      hitCount,
    };
  }

  /** Full combat performance summary for a player. */
  getCombatPerformance(playerId: string, nowMs: number): CombatPerformance {
    const dpsWindow = this.computeDPS(playerId, nowMs);
    const allEvents = this.combatEvents.get(playerId) ?? [];
    const healEvents = this.healEvents.get(playerId) ?? [];
    const goldEvents = this.goldEvents.get(playerId) ?? [];
    const deaths = this.deathLog.get(playerId) ?? [];

    const totalDamageDealt = allEvents.reduce((sum, e) => sum + e.damage, 0);
    const totalDamageTaken = allEvents.reduce((sum, e) => sum + e.damage, 0);
    const totalHealingDone = healEvents.reduce((sum, e) => sum + e.amount, 0);
    const critCount = allEvents.filter((e) => e.isCrit).length;
    const critRate = allEvents.length > 0 ? critCount / allEvents.length : 0;
    const overkillTotal = allEvents.reduce((sum, e) => sum + e.overkill, 0);
    const goldEarned = goldEvents.reduce((sum, e) => sum + e.amount, 0);
    const timeWindowMs = this.opts.dpsWindowMs;

    const hps = timeWindowMs > 0 ? totalHealingDone / (timeWindowMs / 1000) : 0;
    const dps = timeWindowMs > 0 ? totalDamageDealt / (timeWindowMs / 1000) : 0;

    return {
      playerId,
      timeWindowMs,
      dps,
      hps,
      totalDamageDealt,
      totalDamageTaken,
      totalHealingDone,
      critRate,
      overkillTotal,
      deathCount: deaths.length,
      goldEarned,
    };
  }

  /** Elemental damage breakdown for a player. */
  getElementalDamage(playerId: string): ReadonlyArray<{ readonly element: ElementalType; readonly damage: number }> {
    const map = this.elementalDamage.get(playerId);
    if (!map) return [];
    return [...map.entries()].map(([element, damage]) => ({ element, damage }));
  }

  // ─── Death Log ─────────────────────────────────────────────────────

  /** Get death log for a player. */
  getDeathLog(playerId: string): ReadonlyArray<DeathLogEntry> {
    const log = this.deathLog.get(playerId) ?? [];
    return log.map((d) => ({
      victimId: d.victimId,
      killerId: d.killerId,
      zone: d.zone,
      damageTaken: d.damageTaken,
      timestampMs: d.timestampMs,
    }));
  }

  /** Get total death count. */
  getDeathCount(playerId: string): number {
    return (this.deathLog.get(playerId) ?? []).length;
  }

  // ─── Gold ──────────────────────────────────────────────────────────

  /** Get total gold earned by source. */
  getGoldBySource(playerId: string): ReadonlyArray<{ readonly source: GoldEvent['source']; readonly total: number }> {
    const events = this.goldEvents.get(playerId) ?? [];
    const bySource = new Map<string, number>();
    for (const e of events) {
      bySource.set(e.source, (bySource.get(e.source) ?? 0) + e.amount);
    }
    return [...bySource.entries()].map(([source, total]) => ({ source: source as GoldEvent['source'], total }));
  }

  /** Get total gold earned. */
  getTotalGoldEarned(playerId: string): number {
    return (this.goldEvents.get(playerId) ?? []).reduce((sum, e) => sum + e.amount, 0);
  }

  // ─── Dungeon / Skill ───────────────────────────────────────────────

  /** Get dungeon completion count and best time. */
  getDungeonStats(playerId: string, dungeonId: string): {
    readonly completions: number;
    readonly bestTimeMs: number | null;
    readonly worstTimeMs: number | null;
    readonly avgTimeMs: number | null;
  } {
    const completions = (this.dungeonCompletions.get(playerId) ?? []).filter((d) => d.dungeonId === dungeonId);
    if (completions.length === 0) return { completions: 0, bestTimeMs: null, worstTimeMs: null, avgTimeMs: null };
    const times = completions.map((d) => d.timeMs);
    const best = Math.min(...times);
    const worst = Math.max(...times);
    const avg = times.reduce((sum, t) => sum + t, 0) / times.length;
    return { completions: times.length, bestTimeMs: best, worstTimeMs: worst, avgTimeMs: avg };
  }

  /** Get skill use count. */
  getSkillUseCount(playerId: string, skillId: string): number {
    return (this.skillUses.get(playerId) ?? []).filter((s) => s.skillId === skillId).length;
  }

  // ─── Snapshot / Export ─────────────────────────────────────────────

  /** Get a full stats snapshot for export. */
  getSnapshot(playerId: string, nowMs: number): {
    readonly playerId: string;
    readonly combatPerformance: CombatPerformance;
    readonly deathLog: ReadonlyArray<DeathLogEntry>;
    readonly elementalDamage: ReadonlyArray<{ readonly element: ElementalType; readonly damage: number }>;
    readonly goldBySource: ReadonlyArray<{ readonly source: GoldEvent['source']; readonly total: number }>;
  } {
    return {
      playerId,
      combatPerformance: this.getCombatPerformance(playerId, nowMs),
      deathLog: this.getDeathLog(playerId),
      elementalDamage: this.getElementalDamage(playerId),
      goldBySource: this.getGoldBySource(playerId),
    };
  }

  /** Clear all stats for a player. */
  clearPlayer(playerId: string): void {
    this.combatEvents.delete(playerId);
    this.healEvents.delete(playerId);
    this.deathLog.delete(playerId);
    this.goldEvents.delete(playerId);
    this.skillUses.delete(playerId);
    this.dungeonCompletions.delete(playerId);
    this.elementalDamage.delete(playerId);
  }

  /** Clear everything. */
  clearAll(): void {
    this.combatEvents.clear();
    this.healEvents.clear();
    this.deathLog.clear();
    this.goldEvents.clear();
    this.skillUses.clear();
    this.dungeonCompletions.clear();
    this.elementalDamage.clear();
    this.eventCounter = 0;
  }

  /** Total events tracked. */
  get eventCount(): number {
    return this.eventCounter;
  }
}
