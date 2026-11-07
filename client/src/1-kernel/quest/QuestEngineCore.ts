/**
 * QuestEngineCore — D2-style quest tracker.
 *
 * Quest lifecycle:
 *   Available  →  Active  →  Completed  →  Rewarded
 *
 * Objectives:
 *   kill_monster   — kill N monsters of a given template/quality
 *   collect_item   — collect N copies of a given item id
 *   reach_waypoint — reach a given waypoint object id
 *
 * Quests can form dependency chains: a quest is only available when all its
 * prerequisites are in the Rewarded state.
 *
 * Deterministic: all state transitions are explicit, timestamps are
 * caller-supplied monotonic ms. No Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { EventBus } from '@engine/0-foundation/public-api';

export type QuestState = 'available' | 'active' | 'completed' | 'rewarded';

export type ObjectiveType = 'kill_monster' | 'collect_item' | 'reach_waypoint';

export interface QuestObjective {
  readonly id: string;
  readonly type: ObjectiveType;
  /** Human-readable description. */
  readonly description: string;
  /** Target count. */
  readonly target: number;
  /** Optional filter (template id for kill, item id for collect, waypoint id for reach). */
  readonly filter?: string;
}

export interface QuestReward {
  readonly xp: number;
  readonly gold: number;
  /** Item ids granted. */
  readonly items: ReadonlyArray<string>;
}

export interface QuestDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly objectives: ReadonlyArray<QuestObjective>;
  readonly reward: QuestReward;
  /** Quest ids that must be Rewarded before this one becomes available. */
  readonly prerequisites: ReadonlyArray<string>;
  /** Minimum character level to accept. */
  readonly minLevel: number;
}

export interface QuestProgress {
  readonly objectiveId: string;
  readonly current: number;
  readonly target: number;
  readonly completed: boolean;
}

export interface QuestInstance {
  readonly questId: string;
  state: QuestState;
  readonly acceptedAt: number;
  completedAt: number | null;
  rewardedAt: number | null;
  progress: QuestProgress[];
}

export interface QuestEngineOptions {
  /** Event bus for quest events (quest_accepted, quest_completed, etc.). */
  readonly eventBus?: EventBus<Record<string, unknown>>;
}

export interface QuestUpdateResult {
  readonly questId: string;
  readonly objectiveId: string;
  readonly current: number;
  readonly target: number;
  /** True when this update completed the objective. */
  readonly objectiveCompleted: boolean;
  /** True when this update completed the entire quest. */
  readonly questCompleted: boolean;
}

export class QuestEngineCore {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly defs = new Map<string, QuestDef>();
  private readonly instances = new Map<string, QuestInstance>();

  constructor(options: QuestEngineOptions = {}) {
    this.eventBus = options.eventBus ?? new EventBus<Record<string, unknown>>();
  }

  /** Subscribe to quest events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Register a quest definition. */
  registerQuest(def: QuestDef): void {
    this.defs.set(def.id, def);
  }

  /** Get a quest definition. */
  getQuestDef(questId: string): QuestDef | null {
    return this.defs.get(questId) ?? null;
  }

  /** Get a quest instance, or null when not started. */
  getQuest(questId: string): QuestInstance | null {
    return this.instances.get(questId) ?? null;
  }

  /** All quest instances. */
  get allQuests(): readonly QuestInstance[] {
    return [...this.instances.values()];
  }

  /** All active quests. */
  get activeQuests(): readonly QuestInstance[] {
    return [...this.instances.values()].filter((q) => q.state === 'active');
  }

  /** All completed (not yet rewarded) quests. */
  get completedQuests(): readonly QuestInstance[] {
    return [...this.instances.values()].filter((q) => q.state === 'completed');
  }

  /**
   * Whether a quest is available to accept: all prerequisites rewarded,
   * level met, and not already active/completed/rewarded.
   */
  isAvailable(questId: string, characterLevel: number): boolean {
    const def = this.defs.get(questId);
    if (!def) return false;
    const inst = this.instances.get(questId);
    if (inst) return false; // already in some state
    if (characterLevel < def.minLevel) return false;
    for (const pre of def.prerequisites) {
      const preInst = this.instances.get(pre);
      if (!preInst || preInst.state !== 'rewarded') return false;
    }
    return true;
  }

  /**
   * Accept an available quest. Moves it to Active state and initializes
   * objective progress at zero.
   */
  acceptQuest(questId: string, characterLevel: number, nowMs: number): {
    readonly ok: boolean;
    readonly reason?: string;
  } {
    if (!this.isAvailable(questId, characterLevel)) {
      return { ok: false, reason: 'quest not available' };
    }
    const def = this.defs.get(questId)!;
    const progress: QuestProgress[] = def.objectives.map((o) => ({
      objectiveId: o.id,
      current: 0,
      target: o.target,
      completed: o.target <= 0,
    }));
    const inst: QuestInstance = {
      questId,
      state: 'active',
      acceptedAt: nowMs,
      completedAt: null,
      rewardedAt: null,
      progress,
    };
    this.instances.set(questId, inst);
    this.eventBus.emit('quest_accepted', { questId, characterLevel, at: nowMs });
    return { ok: true };
  }

  /**
   * Update progress on an objective. `amount` is added to current (capped at
   * target). Returns the update result and whether the quest completed.
   */
  updateObjective(
    questId: string,
    objectiveId: string,
    amount: number,
    nowMs: number,
  ): QuestUpdateResult | null {
    const inst = this.instances.get(questId);
    if (!inst || inst.state !== 'active') return null;

    const def = this.defs.get(questId);
    if (!def) return null;

    const objDef = def.objectives.find((o) => o.id === objectiveId);
    if (!objDef) return null;

    const progress = inst.progress.find((p) => p.objectiveId === objectiveId);
    if (!progress) return null;
    if (progress.completed) {
      return {
        questId,
        objectiveId,
        current: progress.current,
        target: progress.target,
        objectiveCompleted: false,
        questCompleted: false,
      };
    }

    let current = progress.current + Math.max(0, amount);
    if (current > objDef.target) current = objDef.target;
    const objectiveCompleted = current >= objDef.target;

    // Mutate progress (instances are mutable during active updates).
    const idx = inst.progress.indexOf(progress);
    inst.progress[idx] = { ...progress, current, completed: objectiveCompleted };

    let questCompleted = false;
    if (objectiveCompleted && inst.progress.every((p) => p.completed)) {
      inst.state = 'completed';
      inst.completedAt = nowMs;
      questCompleted = true;
      this.eventBus.emit('quest_completed', { questId, at: nowMs });
    }

    return {
      questId,
      objectiveId,
      current,
      target: objDef.target,
      objectiveCompleted,
      questCompleted,
    };
  }

  /**
   * Claim a completed quest's reward. Moves it to Rewarded state, potentially
   * unlocking dependent quests.
   */
  claimReward(questId: string, nowMs: number): {
    readonly ok: boolean;
    readonly reward?: QuestReward;
    readonly reason?: string;
  } {
    const inst = this.instances.get(questId);
    if (!inst || inst.state !== 'completed') {
      return { ok: false, reason: 'quest not completed' };
    }
    const def = this.defs.get(questId);
    if (!def) return { ok: false, reason: 'quest definition missing' };

    inst.state = 'rewarded';
    inst.rewardedAt = nowMs;
    this.eventBus.emit('quest_rewarded', { questId, reward: def.reward, at: nowMs });
    return { ok: true, reward: def.reward };
  }

  /** Abandon an active quest, returning it to Available (progress reset). */
  abandonQuest(questId: string, nowMs: number): boolean {
    const inst = this.instances.get(questId);
    if (!inst || inst.state !== 'active') return false;
    this.instances.delete(questId);
    this.eventBus.emit('quest_abandoned', { questId, at: nowMs });
    return true;
  }

  /** Get available quests for a character level. */
  getAvailableQuests(characterLevel: number): string[] {
    const out: string[] = [];
    for (const questId of this.defs.keys()) {
      if (this.isAvailable(questId, characterLevel)) out.push(questId);
    }
    return out;
  }

  /** Clear all quest instances (definitions retained). */
  clearInstances(): void {
    this.instances.clear();
  }

  /** Clear everything. */
  clear(): void {
    this.defs.clear();
    this.instances.clear();
  }
}
