// File: client/src/1-kernel/event/DynamicWorldEventEngine.ts
// Phase 3 & 4 — Dynamic World Event Engine.
//
// Dynamic Hub & Chunk World Events (Demon Invasions, Escort Missions,
// Regional Boss Bounties). Tracks event state, spawn schedules, objectives,
// and completion rewards. Integrates with LootTableManager for drop triggers
// and MonsterSpawnerService for mob spawning.
//
// Pure data; no DOM, no UI. All event timing deterministic given monotonic ms.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type EventType =
  | 'demon_invasion'
  | 'escort_mission'
  | 'regional_boss_bounty'
  | 'weather_anomaly'
  | 'caravan_ambush';

export type EventState = 'inactive' | 'announced' | 'active' | 'completed' | 'failed';

export type EventObjectiveType =
  | 'kill_monsters'
  | 'survive_duration'
  | 'reach_waypoint'
  | 'protect_npc'
  | 'collect_items';

export interface EventObjective {
  readonly id: string;
  readonly type: EventObjectiveType;
  readonly target: number;
  readonly description: string;
}

export interface EventReward {
  readonly xp: number;
  readonly gold: number;
  readonly itemIds: ReadonlyArray<string>;
}

export interface WorldEventDef {
  readonly id: string;
  readonly eventType: EventType;
  readonly name: string;
  readonly description: string;
  readonly regionId: string;
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly objectives: ReadonlyArray<EventObjective>;
  readonly reward: EventReward;
  readonly durationSeconds: number;
  readonly announcementSeconds: number;
  readonly spawnRate: number; // monsters per minute (for invasions)
}

export interface WorldEventInstance {
  readonly eventId: string;
  state: EventState;
  readonly regionId: string;
  startedAt: number | null;
  announcedAt: number | null;
  completedAt: number | null;
  expiresAt: number | null;
  objectiveProgress: Array<{ readonly objectiveId: string; current: number }>;
  monstersSpawned: number;
}

export interface DynamicWorldEventOptions {
  /** Default announcement seconds. Default 60. */
  readonly defaultAnnouncementSeconds?: number;
}

export interface SpawnRequest {
  readonly monsterType: string;
  readonly count: number;
  readonly regionId: string;
  readonly at: number;
}

export interface EventCompletionResult {
  readonly ok: boolean;
  readonly eventId: string;
  readonly reward?: EventReward;
  readonly reason?: string;
}

export class DynamicWorldEventEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<DynamicWorldEventOptions>;
  private readonly defs = new Map<string, WorldEventDef>();
  private readonly instances = new Map<string, WorldEventInstance>();
  private readonly regionEvents = new Map<string, string[]>(); // regionId -> eventIds
  private eventCounter = 0;

  constructor(options: Partial<DynamicWorldEventOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...{ defaultAnnouncementSeconds: 60 }, ...options };
    this.registerDefaults();
  }

  /** Subscribe to event events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit an event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register an event definition. */
  registerEventDef(def: WorldEventDef): void {
    this.defs.set(def.id, def);
    let list = this.regionEvents.get(def.regionId);
    if (!list) {
      list = [];
      this.regionEvents.set(def.regionId, list);
    }
    if (!list.includes(def.id)) list.push(def.id);
    this.emit('event_def_registered', { eventId: def.id, name: def.name, regionId: def.regionId });
  }

  /** Get an event definition. */
  getEventDef(eventId: string): WorldEventDef | null {
    return this.defs.get(eventId) ?? null;
  }

  /** Get an event instance. */
  getEventInstance(eventId: string): WorldEventInstance | null {
    return this.instances.get(eventId) ?? null;
  }

  /** All active event instances. */
  get activeEvents(): ReadonlyArray<WorldEventInstance> {
    return [...this.instances.values()].filter((i) => i.state === 'active' || i.state === 'announced');
  }

  /** All events for a region. */
  getEventsForRegion(regionId: string): ReadonlyArray<WorldEventDef> {
    const ids = this.regionEvents.get(regionId) ?? [];
    return ids.map((id) => this.defs.get(id)!).filter(Boolean);
  }

  /**
   * Announce an upcoming event. Transitions to 'announced' state.
   */
  announceEvent(eventId: string, nowMs: number): boolean {
    const def = this.defs.get(eventId);
    if (!def) return false;
    const existing = this.instances.get(eventId);
    if (existing && existing.state !== 'inactive') return false;

    const inst: WorldEventInstance = {
      eventId,
      state: 'announced',
      regionId: def.regionId,
      startedAt: null,
      announcedAt: nowMs,
      completedAt: null,
      expiresAt: nowMs + def.announcementSeconds * 1000 + def.durationSeconds * 1000,
      objectiveProgress: def.objectives.map((o) => ({ objectiveId: o.id, current: 0 })),
      monstersSpawned: 0,
    };
    this.instances.set(eventId, inst);
    this.emit('event_announced', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
    return true;
  }

  /**
   * Start an event. Transitions to 'active'. Must be announced first.
   */
  startEvent(eventId: string, nowMs: number): boolean {
    const inst = this.instances.get(eventId);
    const def = this.defs.get(eventId);
    if (!inst || !def) return false;
    if (inst.state !== 'announced') return false;

    inst.state = 'active';
    inst.startedAt = nowMs;
    this.instances.set(eventId, inst);
    this.emit('event_started', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
    return true;
  }

  /**
   * Update event state. Call each tick with nowMs. Handles auto-start after
   * announcement and auto-complete/fail after duration.
   */
  update(nowMs: number): ReadonlyArray<string> {
    const changed: string[] = [];

    for (const [eventId, inst] of this.instances) {
      const def = this.defs.get(eventId);
      if (!def) continue;

      // Auto-start after announcement.
      if (inst.state === 'announced' && inst.announcedAt !== null && nowMs >= inst.announcedAt + def.announcementSeconds * 1000) {
        inst.state = 'active';
        inst.startedAt = nowMs;
        changed.push(eventId);
        this.emit('event_started', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
      }

      // Check expiration / completion.
      if (inst.state === 'active' && inst.startedAt !== null) {
        const elapsed = nowMs - inst.startedAt;
        if (elapsed >= def.durationSeconds * 1000) {
          // Check if all objectives completed.
          const allDone = inst.objectiveProgress.every((p) => p.current >= def.objectives.find((o) => o.id === p.objectiveId)!.target);
          if (allDone) {
            inst.state = 'completed';
            inst.completedAt = nowMs;
            changed.push(eventId);
            this.emit('event_completed', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
          } else {
            inst.state = 'failed';
            changed.push(eventId);
            this.emit('event_failed', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
          }
        }
      }
    }

    return changed;
  }

  /**
   * Update objective progress. Returns true when progress changed.
   */
  updateObjectiveProgress(eventId: string, objectiveId: string, delta: number, nowMs: number): boolean {
    const inst = this.instances.get(eventId);
    if (!inst || inst.state !== 'active') return false;
    const def = this.defs.get(eventId);
    if (!def) return false;

    const objIdx = inst.objectiveProgress.findIndex((p) => p.objectiveId === objectiveId);
    if (objIdx < 0) return false;

    const obj = def.objectives.find((o) => o.id === objectiveId);
    if (!obj) return false;

    const progress = inst.objectiveProgress[objIdx];
    const newCurrent = Math.min(obj.target, progress.current + Math.max(0, delta));
    if (newCurrent === progress.current) return false;

    inst.objectiveProgress[objIdx] = { ...progress, current: newCurrent };
    this.instances.set(eventId, inst);
    this.emit('event_objective_progress', { eventId, objectiveId, current: newCurrent, target: obj.target, at: nowMs });
    return true;
  }

  /** Record monsters spawned for an event. */
  recordMonstersSpawned(eventId: string, count: number): void {
    const inst = this.instances.get(eventId);
    if (!inst) return;
    inst.monstersSpawned += count;
    this.instances.set(eventId, inst);
  }

  /** Get spawn requests for an active event (for MonsterSpawnerService integration). */
  getSpawnRequests(eventId: string, nowMs: number): ReadonlyArray<SpawnRequest> {
    const inst = this.instances.get(eventId);
    const def = this.defs.get(eventId);
    if (!inst || !def || inst.state !== 'active') return [];

    const requests: SpawnRequest[] = [];
    const elapsedMin = Math.max(0, (nowMs - (inst.startedAt ?? nowMs)) / 60000);
    const expectedSpawns = Math.floor(elapsedMin * def.spawnRate);
    const toSpawn = expectedSpawns - inst.monstersSpawned;
    if (toSpawn > 0) {
      requests.push({ monsterType: 'demon', count: toSpawn, regionId: def.regionId, at: nowMs });
    }
    return requests;
  }

  /** Complete an event manually (e.g. quest turn-in). */
  completeEvent(eventId: string, nowMs: number): EventCompletionResult {
    const inst = this.instances.get(eventId);
    if (!inst) return { ok: false, eventId, reason: 'event_not_found' };
    if (inst.state === 'completed' || inst.state === 'failed') {
      return { ok: false, eventId, reason: 'event_already_ended' };
    }

    const def = this.defs.get(eventId);
    if (!def) return { ok: false, eventId, reason: 'event_def_not_found' };

    inst.state = 'completed';
    inst.completedAt = nowMs;
    this.instances.set(eventId, inst);
    this.emit('event_completed', { eventId, name: def.name, regionId: def.regionId, at: nowMs });
    return { ok: true, eventId, reward: def.reward };
  }

  /** Fail an event manually. */
  failEvent(eventId: string, nowMs: number): boolean {
    const inst = this.instances.get(eventId);
    if (!inst || inst.state === 'completed' || inst.state === 'failed') return false;
    inst.state = 'failed';
    this.instances.set(eventId, inst);
    this.emit('event_failed', { eventId, name: this.defs.get(eventId)?.name ?? '', regionId: inst.regionId, at: nowMs });
    return true;
  }

  /** Number of registered event defs. */
  get eventDefCount(): number {
    return this.defs.size;
  }

  /** Number of active instances. */
  get activeInstanceCount(): number {
    return this.activeEvents.length;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private registerDefaults(): void {
    this.registerEventDef({
      id: 'demon_invasion_west',
      eventType: 'demon_invasion',
      name: 'Demon Invasion: Western Marches',
      description: 'Demons pour through a rift in the Western Marches.',
      regionId: 'western_marches',
      minLevel: 10,
      maxLevel: 60,
      objectives: [
        { id: 'kill_demons', type: 'kill_monsters', target: 40, description: 'Slay 40 demons' },
      ],
      reward: { xp: 5000, gold: 2000, itemIds: [] },
      durationSeconds: 900,
      announcementSeconds: 60,
      spawnRate: 8,
    });

    this.registerEventDef({
      id: 'escort_caravan_north',
      eventType: 'escort_mission',
      name: 'Escort the North Caravan',
      description: 'Protect the merchant caravan traveling north.',
      regionId: 'northern_pass',
      minLevel: 15,
      maxLevel: 50,
      objectives: [
        { id: 'reach_north', type: 'reach_waypoint', target: 1, description: 'Reach the northern waypoint' },
        { id: 'protect_merchant', type: 'protect_npc', target: 1, description: 'Keep the merchant alive' },
      ],
      reward: { xp: 3500, gold: 1500, itemIds: [] },
      durationSeconds: 600,
      announcementSeconds: 45,
      spawnRate: 4,
    });

    this.registerEventDef({
      id: 'regional_boss_bounty_crypt',
      eventType: 'regional_boss_bounty',
      name: 'Crypt Lord Bounty',
      description: 'Hunt the Crypt Lord in the Sunken Crypt.',
      regionId: 'sunken_crypt',
      minLevel: 30,
      maxLevel: 70,
      objectives: [
        { id: 'kill_crypt_lord', type: 'kill_monsters', target: 1, description: 'Defeat the Crypt Lord' },
      ],
      reward: { xp: 10000, gold: 5000, itemIds: [] },
      durationSeconds: 1200,
      announcementSeconds: 90,
      spawnRate: 2,
    });
  }
}
