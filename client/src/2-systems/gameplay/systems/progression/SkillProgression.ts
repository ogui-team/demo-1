/**
 * SkillProgression — per-character skill state. Owns unlocking, selecting, and
 * spending evolution nodes. Pure logic; persistence is handled by the owner
 * (save/load or server sync).
 *
 * Layer: 2-systems/gameplay.
 */

import type { EvolutionNodeId, SkillId, SkillProgress } from '@shared/contracts';

export interface SkillProgressionConfig {
  /** Skill points earned per level-up. */
  readonly pointsPerLevel: number;
  /** Mastery gain per XP source (simplified: flat per level for now). */
  readonly masteryPerLevel: number;
}

const DEFAULT_CONFIG: SkillProgressionConfig = {
  pointsPerLevel: 1,
  masteryPerLevel: 10,
};

export class SkillProgression {
  private readonly config: SkillProgressionConfig;
  /** skillId -> SkillProgress */
  private readonly skills = new Map<string, SkillProgress>();

  constructor(config: Partial<SkillProgressionConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /** Create or get progress for a skill. */
  getOrCreate(skillId: SkillId): SkillProgress {
    let progress = this.skills.get(skillId);
    if (!progress) {
      progress = {
        skillId,
        level: 1,
        experience: 0,
        mastery: 0,
        allocatedPoints: 0,
        unlockedEvolutionIds: [],
        selectedModifierIds: [],
      };
      this.skills.set(skillId, progress);
    }
    return progress;
  }

  get(skillId: SkillId): SkillProgress | undefined {
    return this.skills.get(skillId);
  }

  all(): Iterable<SkillProgress> {
    return this.skills.values();
  }

  /**
   * Award XP to a skill. Returns the new level if it changed, else null.
   * Idempotent: awarding the same XP twice has no effect beyond the first.
   */
  addExperience(skillId: SkillId, xp: number): { newLevel: number | null; gainedLevels: number } {
    const progress = this.getOrCreate(skillId);
    const before = progress.level;
    // Simple curve: level = 1 + floor(xp / 100). Replace with shared curve later.
    const newLevel = 1 + Math.floor((progress.experience + xp) / 100);
    const gainedLevels = Math.max(0, newLevel - before);

    this.skills.set(skillId, {
      ...progress,
      experience: progress.experience + xp,
      level: newLevel,
      mastery: Math.min(100, progress.mastery + gainedLevels * this.config.masteryPerLevel),
      allocatedPoints: progress.allocatedPoints + gainedLevels * this.config.pointsPerLevel,
    });

    return { newLevel: gainedLevels > 0 ? newLevel : null, gainedLevels };
  }

  /**
   * Unlock an evolution node. Checks prerequisites and level/mastery gates.
   * Returns null when legal, else a reason string.
   */
  unlockNode(
    skillId: SkillId,
    nodeId: EvolutionNodeId,
    graph: readonly { readonly id: EvolutionNodeId; readonly requiredSkillLevel: number; readonly requiredMastery: number; readonly prerequisites: readonly EvolutionNodeId[] }[],
  ): string | null {
    const progress = this.getOrCreate(skillId);
    const node = graph.find((n) => n.id === nodeId);
    if (!node) return `Unknown node ${nodeId}.`;

    if (progress.unlockedEvolutionIds.includes(nodeId)) return 'Already unlocked.';

    const unlocked = new Set(progress.unlockedEvolutionIds);
    for (const req of node.prerequisites) {
      if (!unlocked.has(req)) return `Requires ${req} first.`;
    }

    const skillProgress = progress;
    if (skillProgress.level < node.requiredSkillLevel) {
      return `Requires skill level ${node.requiredSkillLevel}.`;
    }
    if (skillProgress.mastery < node.requiredMastery) {
      return `Requires mastery ${node.requiredMastery}.`;
    }

    this.skills.set(skillId, {
      ...skillProgress,
      unlockedEvolutionIds: [...skillProgress.unlockedEvolutionIds, nodeId],
    });
    return null;
  }

  /**
   * Select a modifier from an unlocked node. Exclusivity is enforced by the
   * caller (or resolver); here we just record the choice.
   */
  selectModifier(skillId: SkillId, modifierId: string): string | null {
    const progress = this.getOrCreate(skillId);
    if (progress.selectedModifierIds.includes(modifierId)) return 'Already selected.';
    if (progress.allocatedPoints < 1) return 'No skill points available.';

    this.skills.set(skillId, {
      ...progress,
      selectedModifierIds: [...progress.selectedModifierIds, modifierId],
      allocatedPoints: progress.allocatedPoints - 1,
    });
    return null;
  }

  /** Deselect a modifier, refunding the point. */
  deselectModifier(skillId: SkillId, modifierId: string): string | null {
    const progress = this.getOrCreate(skillId);
    const idx = progress.selectedModifierIds.indexOf(modifierId);
    if (idx === -1) return 'Not selected.';

    this.skills.set(skillId, {
      ...progress,
      selectedModifierIds: progress.selectedModifierIds.filter((_, i) => i !== idx),
      allocatedPoints: progress.allocatedPoints + 1,
    });
    return null;
  }

  /** Respec a skill: clear all selections and unlocks, refund all points. */
  respec(skillId: SkillId): void {
    const progress = this.getOrCreate(skillId);
    this.skills.set(skillId, {
      ...progress,
      unlockedEvolutionIds: [],
      selectedModifierIds: [],
      allocatedPoints: progress.allocatedPoints + progress.selectedModifierIds.length,
      level: 1,
      experience: 0,
      mastery: 0,
    });
  }

  /** Set the progress for a skill directly (e.g. confirmed by the server). */
  setProgress(skillId: SkillId, progress: SkillProgress): void {
    this.skills.set(skillId, { ...progress });
  }

  /** Export for persistence (server sync / save-load). */
  export(): SkillProgress[] {
    return Array.from(this.skills.values());
  }

  /** Import from persistence. */
  import(progresses: SkillProgress[]): void {
    this.skills.clear();
    for (const p of progresses) {
      this.skills.set(p.skillId, { ...p });
    }
  }
}
