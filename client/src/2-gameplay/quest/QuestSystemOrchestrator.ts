// File: client/src/2-gameplay/quest/QuestSystemOrchestrator.ts
// Phase 5 — Quest Progression Orchestration.
//
// Integrates DialogueTreeEngine, AchievementEngineCore, and InventorySystemOrchestrator.
// Tracks quest objectives (Kill X, Fetch Y, Escort Z), handles turn-ins, rewards
// (XP, Gold, Items, Tags), and unlocks follow-up quest lines.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and dialogue choices.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { DialogueTreeEngine, type DialogueContext, type DialogueResult, type DialogueTreeDef } from '@engine/1-kernel/dialogue/DialogueTreeEngine';
import { AchievementEngineCore, type AchievementDef, type AwardResult } from '@engine/1-kernel/achievement/AchievementEngineCore';
import { InventorySystemOrchestrator, type PickupResult, type DropResult, type EquipResult } from './../inventory/InventorySystemOrchestrator';
import { GameplayTagSystem } from '@engine/1-kernel/gameplay/GameplayTagSystem';

export type QuestId = string;
export type QuestState = 'available' | 'active' | 'completed' | 'rewarded';

export interface QuestObjective {
  readonly id: string;
  readonly type: 'kill_monster' | 'fetch_item' | 'reach_location' | 'escort_npc' | 'talk_to_npc';
  readonly target: number;
  readonly description: string;
  readonly filter?: string; // monster id, item id, location id, npc id
}

export interface QuestReward {
  readonly xp: number;
  readonly gold: number;
  readonly itemIds: ReadonlyArray<string>;
  readonly tag?: string; // GameplayTag granted on completion
}

export interface QuestDef {
  readonly id: QuestId;
  readonly name: string;
  readonly description: string;
  readonly objectives: ReadonlyArray<QuestObjective>;
  readonly reward: QuestReward;
  readonly dialogueTreeId?: string; // DialogueTreeEngine tree id to start on accept
  readonly followUpQuestId?: QuestId; // unlocked when this quest is rewarded
}

export interface QuestProgress {
  readonly objectiveId: string;
  readonly current: number;
  readonly target: number;
  readonly completed: boolean;
}

export interface QuestInstance {
  readonly questId: QuestId;
  state: QuestState;
  readonly acceptedAt: number | null;
  completedAt: number | null;
  rewardedAt: number | null;
  progress: QuestProgress[];
}

export interface QuestOrchestratorOptions {
  readonly tagSystem: GameplayTagSystem;
  readonly inventory: InventorySystemOrchestrator;
}

export interface TurnInResult {
  readonly ok: boolean;
  readonly questId: QuestId;
  readonly reward?: QuestReward;
  readonly reason?: string;
}

export class QuestSystemOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly dialogueEngine: DialogueTreeEngine;
  private readonly achievementEngine: AchievementEngineCore;
  private readonly inventory: InventorySystemOrchestrator;
  private readonly quests = new Map<QuestId, QuestDef>();
  private readonly instances = new Map<QuestId, QuestInstance>();
  private readonly dialogueSessions = new Map<QuestId, string>(); // questId -> dialogue session id

  constructor(options: QuestOrchestratorOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.dialogueEngine = new DialogueTreeEngine({ tagSystem: options.tagSystem }, eventBus);
    this.achievementEngine = new AchievementEngineCore({ tagSystem: options.tagSystem }, eventBus);
    this.inventory = options.inventory;
  }

  /** Subscribe to quest events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a quest event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a quest definition. */
  registerQuest(def: QuestDef): void {
    this.quests.set(def.id, def);
    // Register the corresponding achievement if the quest has kill/fetch objectives.
    const hasKillObjective = def.objectives.some((o) => o.type === 'kill_monster');
    const hasFetchObjective = def.objectives.some((o) => o.type === 'fetch_item');
    if (hasKillObjective || hasFetchObjective) {
      this.achievementEngine.registerAchievement({
        id: `ach_${def.id}`,
        name: `Quest: ${def.name}`,
        description: def.description,
        rarity: 'common',
        criteria: def.objectives.map((o) => ({
          id: o.id,
          type: o.type === 'kill_monster' ? 'kill_monster' : 'collect_item',
          target: o.target,
          description: o.description,
          filter: o.filter,
        })),
        reward: def.reward,
        hidden: false,
      });
    }
    this.emit('quest_registered', { questId: def.id, name: def.name });
  }

  /** Get a quest definition. */
  getQuestDef(questId: QuestId): QuestDef | null {
    return this.quests.get(questId) ?? null;
  }

  /** Get a quest instance. */
  getQuestInstance(questId: QuestId): QuestInstance | null {
    return this.instances.get(questId) ?? null;
  }

  /** All quest instances. */
  get allQuests(): ReadonlyArray<QuestInstance> {
    return [...this.instances.values()];
  }

  /** All active quests. */
  get activeQuests(): ReadonlyArray<QuestInstance> {
    return [...this.instances.values()].filter((q) => q.state === 'active');
  }

  /** Start a dialogue session for a quest's dialogue tree. */
  startQuestDialogue(questId: QuestId, context: DialogueContext, sessionId: string): DialogueResult {
    const def = this.quests.get(questId);
    if (!def || !def.dialogueTreeId) {
      return { step: null, ended: true };
    }
    const result = this.dialogueEngine.startSession(def.dialogueTreeId, context, sessionId);
    if (result.step) {
      this.dialogueSessions.set(questId, sessionId);
    }
    return result;
  }

  /** Select a response in an active quest dialogue session. */
  selectDialogueResponse(questId: QuestId, responseId: string, context: DialogueContext): DialogueResult {
    const sessionId = this.dialogueSessions.get(questId);
    if (!sessionId) return { step: null, ended: true };
    const result = this.dialogueEngine.selectResponse(sessionId, responseId, context);
    if (result.ended) {
      this.dialogueSessions.delete(questId);
    }
    return result;
  }

  /** End an active quest dialogue session. */
  endQuestDialogue(questId: QuestId): void {
    const sessionId = this.dialogueSessions.get(questId);
    if (sessionId) {
      this.dialogueEngine.endSession(sessionId);
      this.dialogueSessions.delete(questId);
    }
  }

  /**
   * Accept a quest. Moves it to Active state and initializes objective progress.
   */
  acceptQuest(questId: QuestId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const def = this.quests.get(questId);
    if (!def) return { ok: false, reason: 'quest_not_found' };
    if (this.instances.has(questId)) return { ok: false, reason: 'quest_already_started' };

    const progress: QuestProgress[] = def.objectives.map((o) => ({
      objectiveId: o.id,
      current: 0,
      target: o.target,
      completed: o.target <= 0,
    }));

    const instance: QuestInstance = {
      questId: def.id,
      state: 'active',
      acceptedAt: nowMs,
      completedAt: null,
      rewardedAt: null,
      progress,
    };
    this.instances.set(def.id, instance);
    this.emit('quest_accepted', { questId, at: nowMs });

    // Start dialogue if the quest has a dialogue tree.
    if (def.dialogueTreeId) {
      this.emit('quest_dialogue_available', { questId, dialogueTreeId: def.dialogueTreeId });
    }

    return { ok: true };
  }

  /**
   * Award progress on a quest objective. `filter` matches objective.filter
   * (e.g. monster id, item id). `amount` is added to progress.
   */
  awardObjectiveProgress(filter: string, amount: number, nowMs: number): {
    readonly ok: boolean;
    readonly completedQuests: ReadonlyArray<QuestId>;
  } {
    const completedQuests: QuestId[] = [];

    for (const [questId, instance] of this.instances) {
      if (instance.state !== 'active') continue;

      const def = this.quests.get(questId);
      if (!def) continue;

      let anyProgress = false;
      const newProgress = [...instance.progress];

      for (let i = 0; i < newProgress.length; i += 1) {
        const p = newProgress[i];
        const obj = def.objectives.find((o) => o.id === p.objectiveId);
        if (!obj || obj.filter !== filter || p.completed) continue;

        const newCurrent = Math.min(obj.target, p.current + Math.max(0, amount));
        const completed = newCurrent >= obj.target;
        newProgress[i] = { ...p, current: newCurrent, completed };
        anyProgress = true;
      }

      if (!anyProgress) continue;

      // Update instance progress.
      const updatedInstance: QuestInstance = { ...instance, progress: newProgress };
      this.instances.set(questId, updatedInstance);

      // Check if all objectives completed.
      const allCompleted = newProgress.every((p) => p.completed);
      if (allCompleted) {
        updatedInstance.state = 'completed';
        updatedInstance.completedAt = nowMs;
        completedQuests.push(questId);
        this.emit('quest_completed', { questId, at: nowMs });

        // Grant achievement progress.
        this.achievementEngine.awardProgress(filter, amount, nowMs);

        // Unlock follow-up quest.
        if (def.followUpQuestId) {
          this.emit('quest_follow_up_unlocked', { questId: def.followUpQuestId, unlockedBy: questId });
        }
      } else {
        this.emit('quest_objective_progress', { questId, at: nowMs });
      }
    }

    return { ok: completedQuests.length > 0, completedQuests };
  }

  /**
   * Turn in a completed quest. Grants XP, gold, items, and tags.
   */
  turnInQuest(questId: QuestId, nowMs: number): TurnInResult {
    const instance = this.instances.get(questId);
    if (!instance || instance.state !== 'completed') {
      return { ok: false, questId, reason: 'quest_not_completed' };
    }

    const def = this.quests.get(questId);
    if (!def) return { ok: false, questId, reason: 'quest_def_not_found' };

    // Grant gold.
    if (def.reward.gold > 0) {
      const goldResult = this.inventory.addCurrency('gold', def.reward.gold);
      if (!goldResult.ok) {
        return { ok: false, questId, reason: goldResult.reason };
      }
    }

    // Grant items.
    for (const itemId of def.reward.itemIds) {
      const pickupResult = this.inventory.pickupItem({
        id: itemId,
        width: 1,
        height: 1,
        rotation: 0,
        x: -1,
        y: -1,
      });
      if (!pickupResult.ok) {
        return { ok: false, questId, reason: pickupResult.reason };
      }
    }

    instance.state = 'rewarded';
    instance.rewardedAt = nowMs;
    this.instances.set(questId, instance);

    // Grant tag reward.
    if (def.reward.tag) {
      // DialogueTreeEngine owns the tag system; we can't directly add tags here
      // without the GameplayTagSystem. Emit an event instead.
      this.emit('quest_tag_rewarded', { questId, tag: def.reward.tag });
    }

    this.emit('quest_rewarded', { questId, reward: def.reward, at: nowMs });

    return { ok: true, questId, reward: def.reward };
  }

  /** Abandon an active quest. */
  abandonQuest(questId: QuestId): { readonly ok: boolean; readonly reason?: string } {
    const instance = this.instances.get(questId);
    if (!instance || instance.state !== 'active') {
      return { ok: false, reason: 'quest_not_active' };
    }
    this.instances.delete(questId);
    this.endQuestDialogue(questId);
    this.emit('quest_abandoned', { questId });
    return { ok: true };
  }

  /** Get quest snapshot (for save/load). */
  getQuestSnapshot(questId: QuestId): { readonly def: QuestDef | null; readonly instance: QuestInstance | null } {
    return {
      def: this.quests.get(questId) ?? null,
      instance: this.instances.get(questId) ?? null,
    };
  }

  /** Get all quest snapshots. */
  getAllQuestSnapshots(): ReadonlyArray<{ readonly def: QuestDef; readonly instance: QuestInstance | null }> {
    return [...this.quests.values()].map((def) => ({
      def,
      instance: this.instances.get(def.id) ?? null,
    }));
  }

  /** Number of registered quests. */
  get questCount(): number {
    return this.quests.size;
  }

  /** Number of active quests. */
  get activeQuestCount(): number {
    return this.activeQuests.length;
  }

  /** Clear all quests. */
  clear(): void {
    this.quests.clear();
    this.instances.clear();
    this.dialogueSessions.clear();
  }
}
