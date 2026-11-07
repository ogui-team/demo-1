// File: client/src/1-kernel/achievement/AchievementEngineCore.ts
// Phase 3 & 4 — Achievement & Challenge Tracker.
//
// Account & Character Achievement/Challenge Tracker (Kill counts, Boss defeats,
// Dungeon completions). Tracks criteria progress, unlocks achievements, and
// grants rewards (XP, gold, titles, tags). Integrates with GameplayTagSystem
// for 'achievement_' tags on unlock.
//
// Pure data; deterministic given event inputs. No Math.random.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type AchievementId = string;
export type CriterionType =
  | 'kill_monster'
  | 'kill_boss'
  | 'complete_dungeon'
  | 'collect_item'
  | 'reach_level'
  | 'use_skill'
  | 'survive_seconds'
  | 'deal_damage'
  | 'take_damage'
  | 'heal_amount';

export type AchievementRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

export type AchievementState = 'locked' | 'in_progress' | 'completed' | 'claimed';

export interface AchievementCriterion {
  readonly id: string;
  readonly type: CriterionType;
  readonly target: number;
  readonly description: string;
  readonly filter?: string; // monster id, dungeon id, item id, skill id, etc.
}

export interface AchievementReward {
  readonly xp: number;
  readonly gold: number;
  readonly itemIds: ReadonlyArray<string>;
  readonly title?: string;
  readonly tag?: string; // GameplayTag granted on completion
}

export interface AchievementDef {
  readonly id: AchievementId;
  readonly name: string;
  readonly description: string;
  readonly rarity: AchievementRarity;
  readonly criteria: ReadonlyArray<AchievementCriterion>;
  readonly reward: AchievementReward;
  readonly hidden: boolean; // hidden until first progress
  readonly parentAchievementId?: AchievementId; // for chains
}

export interface CriterionProgress {
  readonly criterionId: string;
  current: number;
  readonly target: number;
  completed: boolean;
}

export interface AchievementInstance {
  readonly achievementId: AchievementId;
  state: AchievementState;
  progress: Array<CriterionProgress>;
  startedAt: number | null;
  completedAt: number | null;
  claimedAt: number | null;
}

export interface AchievementSnapshot {
  readonly achievementId: AchievementId;
  readonly name: string;
  readonly description: string;
  readonly rarity: AchievementRarity;
  readonly state: AchievementState;
  readonly progress: ReadonlyArray<CriterionProgress>;
  readonly allCompleted: boolean;
}

export interface AwardResult {
  readonly ok: boolean;
  readonly achievementId: AchievementId;
  readonly newlyCompleted: ReadonlyArray<AchievementId>;
  readonly reward?: AchievementReward;
  readonly reason?: string;
}

export interface AchievementEngineOptions {
  /** Tag system for granting achievement tags. */
  readonly tagSystem: GameplayTagSystem;
  /** Whether hidden achievements show progress before starting. Default false. */
  readonly revealHiddenOnStart?: boolean;
}

export class AchievementEngineCore {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly revealHiddenOnStart: boolean;
  private readonly defs = new Map<AchievementId, AchievementDef>();
  private readonly instances = new Map<AchievementId, AchievementInstance>();
  private readonly criteriaToAchievement = new Map<string, AchievementId[]>(); // criterion filter -> achievement ids

  constructor(options: AchievementEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.revealHiddenOnStart = options.revealHiddenOnStart ?? false;
    this.registerDefaults();
  }

  /** Subscribe to achievement events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit an achievement event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register an achievement definition. */
  registerAchievement(def: AchievementDef): void {
    this.defs.set(def.id, def);
    for (const crit of def.criteria) {
      if (crit.filter) {
        let list = this.criteriaToAchievement.get(crit.filter);
        if (!list) {
          list = [];
          this.criteriaToAchievement.set(crit.filter, list);
        }
        list.push(def.id);
      }
    }
    this.emit('achievement_registered', { achievementId: def.id, name: def.name, rarity: def.rarity });
  }

  /** Get an achievement definition. */
  getAchievementDef(achievementId: AchievementId): AchievementDef | null {
    return this.defs.get(achievementId) ?? null;
  }

  /** Get an achievement instance. */
  getInstance(achievementId: AchievementId): AchievementInstance | null {
    return this.instances.get(achievementId) ?? null;
  }

  /** All achievement instances. */
  get allInstances(): ReadonlyArray<AchievementInstance> {
    return [...this.instances.values()];
  }

  /** All completed achievements. */
  get completedAchievements(): ReadonlyArray<AchievementId> {
    return [...this.instances.values()]
      .filter((i) => i.state === 'completed')
      .map((i) => i.achievementId);
  }

  /** All claimed achievements. */
  get claimedAchievements(): ReadonlyArray<AchievementId> {
    return [...this.instances.values()]
      .filter((i) => i.state === 'claimed')
      .map((i) => i.achievementId);
  }

  /** Get snapshot for an achievement. */
  getSnapshot(achievementId: AchievementId): AchievementSnapshot | null {
    const def = this.defs.get(achievementId);
    if (!def) return null;
    const inst = this.instances.get(achievementId);
    if (!inst) {
      // Not started.
      return def.hidden && !this.revealHiddenOnStart
        ? null
        : {
            achievementId: def.id,
            name: def.hidden ? '???' : def.name,
            description: def.hidden ? '???' : def.description,
            rarity: def.rarity,
            state: 'locked',
            progress: def.criteria.map((c) => ({ criterionId: c.id, current: 0, target: c.target, completed: false })),
            allCompleted: false,
          };
    }
    const allCompleted = inst.progress.every((p) => p.completed);
    return {
      achievementId: def.id,
      name: def.name,
      description: def.description,
      rarity: def.rarity,
      state: inst.state,
      progress: [...inst.progress],
      allCompleted,
    };
  }

  /** All snapshots (respecting hidden visibility). */
  getAllSnapshots(): ReadonlyArray<AchievementSnapshot> {
    const out: AchievementSnapshot[] = [];
    for (const id of this.defs.keys()) {
      const snap = this.getSnapshot(id);
      if (snap) out.push(snap);
    }
    return out;
  }

  /**
   * Award progress on a criterion. `filter` matches criterion.filter (e.g.
   * monster id, dungeon id). `amount` is added to progress.
   * Returns newly completed achievements and rewards.
   */
  awardProgress(filter: string, amount: number, nowMs: number): AwardResult {
    const achievementIds = this.criteriaToAchievement.get(filter) ?? [];
    const newlyCompleted: AchievementId[] = [];
    let lastReward: AchievementReward | undefined;

    for (const aid of achievementIds) {
      const result = this.awardCriterionProgress(aid, filter, amount, nowMs);
      if (result.completed) {
        newlyCompleted.push(aid);
        lastReward = result.reward;
      }
    }

    return {
      ok: newlyCompleted.length > 0,
      achievementId: newlyCompleted[0] ?? '',
      newlyCompleted,
      reward: lastReward,
      reason: newlyCompleted.length > 0 ? undefined : 'no_progress',
    };
  }

  /** Claim a completed achievement's reward. */
  claimReward(achievementId: AchievementId, nowMs: number): { readonly ok: boolean; readonly reward?: AchievementReward; readonly reason?: string } {
    const inst = this.instances.get(achievementId);
    if (!inst) return { ok: false, reason: 'achievement_not_started' };
    if (inst.state !== 'completed') return { ok: false, reason: 'achievement_not_completed' };

    inst.state = 'claimed';
    inst.claimedAt = nowMs;
    this.instances.set(achievementId, inst);

    const def = this.defs.get(achievementId);
    if (!def) return { ok: false, reason: 'achievement_def_not_found' };

    // Grant tag.
    if (def.reward.tag) {
      this.tagSystem.addTags([def.reward.tag]);
    }

    this.emit('achievement_claimed', { achievementId, reward: def.reward, at: nowMs });
    return { ok: true, reward: def.reward };
  }

  /** Start an achievement (move from locked to in_progress). */
  startAchievement(achievementId: AchievementId, nowMs: number): boolean {
    const def = this.defs.get(achievementId);
    if (!def) return false;
    const existing = this.instances.get(achievementId);
    if (existing) return false;

    const inst: AchievementInstance = {
      achievementId,
      state: 'in_progress',
      progress: def.criteria.map((c) => ({ criterionId: c.id, current: 0, target: c.target, completed: false })),
      startedAt: nowMs,
      completedAt: null,
      claimedAt: null,
    };
    this.instances.set(achievementId, inst);
    this.emit('achievement_started', { achievementId, name: def.name, at: nowMs });
    return true;
  }

  /** Check if an achievement is fully completed (all criteria met). */
  isCompleted(achievementId: AchievementId): boolean {
    const inst = this.instances.get(achievementId);
    return !!inst && inst.state === 'completed';
  }

  /** Check if claimed. */
  isClaimed(achievementId: AchievementId): boolean {
    const inst = this.instances.get(achievementId);
    return !!inst && inst.state === 'claimed';
  }

  /** Number of registered achievements. */
  get achievementCount(): number {
    return this.defs.size;
  }

  /** Number of completed achievements. */
  get completedCount(): number {
    return this.completedAchievements.length;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private awardCriterionProgress(
    achievementId: AchievementId,
    filter: string,
    amount: number,
    nowMs: number,
  ): { readonly completed: boolean; readonly reward?: AchievementReward } {
    const inst = this.instances.get(achievementId);
    const def = this.defs.get(achievementId);
    if (!inst || !def) return { completed: false };
    if (inst.state !== 'in_progress') return { completed: false };

    const progress = [...inst.progress];
    let anyCompleted = false;

    for (let i = 0; i < progress.length; i += 1) {
      const p = progress[i];
      const crit = def.criteria.find((c) => c.id === p.criterionId);
      if (!crit || crit.filter !== filter || p.completed) continue;

      const newCurrent = Math.min(crit.target, p.current + Math.max(0, amount));
      const completed = newCurrent >= crit.target;
      progress[i] = { ...p, current: newCurrent, completed };
      if (completed) anyCompleted = true;
    }

    inst.progress = progress;
    this.instances.set(achievementId, inst);

    // Check if all criteria completed.
    const allCompleted = progress.every((p) => p.completed);
    if (allCompleted && inst.state === 'in_progress') {
      inst.state = 'completed';
      inst.completedAt = nowMs;
      this.instances.set(achievementId, inst);
      this.emit('achievement_completed', { achievementId, name: def.name, rarity: def.rarity, at: nowMs });
      return { completed: true, reward: def.reward };
    }

    return { completed: anyCompleted };
  }

  private registerDefaults(): void {
    this.registerAchievement({
      id: 'first_blood',
      name: 'First Blood',
      description: 'Slay your first monster.',
      rarity: 'common',
      criteria: [
        { id: 'kill_any', type: 'kill_monster', target: 1, description: 'Kill 1 monster' },
      ],
      reward: { xp: 100, gold: 50, itemIds: [], tag: 'ach_first_blood' },
      hidden: false,
    });

    this.registerAchievement({
      id: 'dungeon_delver',
      name: 'Dungeon Delver',
      description: 'Complete 5 dungeons.',
      rarity: 'uncommon',
      criteria: [
        { id: 'complete_dungeons', type: 'complete_dungeon', target: 5, description: 'Complete 5 dungeons' },
      ],
      reward: { xp: 1000, gold: 500, itemIds: [], tag: 'ach_dungeon_delver' },
      hidden: false,
    });

    this.registerAchievement({
      id: 'boss_slayer',
      name: 'Boss Slayer',
      description: 'Defeat 10 bosses.',
      rarity: 'rare',
      criteria: [
        { id: 'kill_bosses', type: 'kill_boss', target: 10, description: 'Defeat 10 bosses' },
      ],
      reward: { xp: 5000, gold: 2000, itemIds: [], tag: 'ach_boss_slayer' },
      hidden: false,
    });

    this.registerAchievement({
      id: 'level_60',
      name: 'Sixty',
      description: 'Reach character level 60.',
      rarity: 'epic',
      criteria: [
        { id: 'reach_level_60', type: 'reach_level', target: 60, description: 'Reach level 60' },
      ],
      reward: { xp: 10000, gold: 10000, itemIds: [], tag: 'ach_level_60' },
      hidden: false,
    });

    this.registerAchievement({
      id: 'legendary_hero',
      name: 'Legendary Hero',
      description: 'Complete all other achievements.',
      rarity: 'legendary',
      criteria: [
        { id: 'complete_all', type: 'complete_dungeon', target: 1, description: 'Placeholder chain criterion' },
      ],
      reward: { xp: 50000, gold: 50000, itemIds: [], title: 'Legendary Hero', tag: 'ach_legendary_hero' },
      hidden: true,
      parentAchievementId: 'boss_slayer',
    });
  }
}
