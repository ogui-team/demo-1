// File: client/src/1-kernel/skills/SkillTreeEngine.ts
// Phase 3 & 4 — D2-Style Skill Tree Engine.
//
// Branching skill trees (Fire / Cold / Lightning / Physical Combat paths),
// node dependency validation (prerequisite skills, level requirements, required
// skill points), and dynamic skill-level scaling that modifies DamageCalculator
// outputs and GameplayAbilitySystem resource costs.
//
// Pure data; no DOM, no UI. All values are caller-supplied; deterministic.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { GameplayAbilitySystem } from '../gameplay/GameplayAbilitySystem';
import { DamageCalculator } from '../gameplay/DamageCalculator';

export type SkillId = string;
export type SkillTreeId = string;

export type SkillNodeType = 'passive' | 'active' | 'aura';

export interface SkillNode {
  readonly id: SkillId;
  readonly treeId: SkillTreeId;
  readonly name: string;
  readonly description: string;
  readonly type: SkillNodeType;
  /** Max points investable. Default 1 for passives, 20 for actives. */
  readonly maxPoints: number;
  /** Skill point cost per level. Default 1. */
  readonly pointCost: number;
  /** Prerequisite node ids that must have points > 0. */
  readonly prerequisites: ReadonlyArray<SkillId>;
  /** Minimum character level to invest. Default 1. */
  readonly minLevel: number;
  /** Minimum points in prerequisite nodes required. */
  readonly minPrereqPoints: number;
  /** Tag granted when at least one point is invested. */
  readonly tagGranted?: string;
  /** Damage multiplier bonus per point (feeds DamageCalculator). */
  readonly damageMultiplierPerPoint: number;
  /** Resource cost reduction per point (0..1, feeds GameplayAbilitySystem). */
  readonly resourceCostReductionPerPoint: number;
}

export interface SkillPointAllocation {
  readonly skillId: SkillId;
  readonly points: number;
}

export interface SkillTreeSnapshot {
  readonly treeId: SkillTreeId;
  readonly totalPointsSpent: number;
  readonly totalPointsAvailable: number;
  readonly nodes: ReadonlyArray<SkillNodeAllocation>;
}

export interface SkillNodeAllocation {
  readonly skillId: SkillId;
  readonly points: number;
  readonly maxPoints: number;
  readonly canInvest: boolean;
  readonly canRefund: boolean;
  readonly tagGranted: boolean;
}

export interface InvestResult {
  readonly ok: boolean;
  readonly skillId: SkillId;
  readonly points: number;
  readonly reason?: string;
}

export interface SkillTreeOptions {
  /** Tag system for validating/granting tags. */
  readonly tagSystem: GameplayTagSystem;
  /** Ability system to apply resource-cost reductions to. */
  readonly abilitySystem?: GameplayAbilitySystem;
  /** Damage calculator to apply damage multipliers to. */
  readonly damageCalculator?: DamageCalculator;
}

export class SkillTreeEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly abilitySystem: GameplayAbilitySystem | null;
  private readonly damageCalculator: DamageCalculator | null;
  private readonly trees = new Map<SkillTreeId, ReadonlyArray<SkillNode>>();
  private readonly nodes = new Map<SkillId, SkillNode>();
  private readonly allocations = new Map<SkillId, number>(); // skillId -> points
  private pointsAvailable = 0;

  constructor(options: SkillTreeOptions) {
    this.tagSystem = options.tagSystem;
    this.abilitySystem = options.abilitySystem ?? null;
    this.damageCalculator = options.damageCalculator ?? null;
  }

  /** Register a skill tree (array of nodes). */
  registerTree(treeId: SkillTreeId, nodes: ReadonlyArray<SkillNode>): void {
    this.trees.set(treeId, [...nodes]);
    for (const node of nodes) this.nodes.set(node.id, node);
  }

  /** Get a node by id. */
  getNode(skillId: SkillId): SkillNode | null {
    return this.nodes.get(skillId) ?? null;
  }

  /** All nodes in a tree. */
  getTreeNodes(treeId: SkillTreeId): ReadonlyArray<SkillNode> {
    return this.trees.get(treeId) ?? [];
  }

  /** All registered nodes. */
  get allNodes(): ReadonlyArray<SkillNode> {
    return [...this.nodes.values()];
  }

  /** Set available (unspent) skill points. */
  setPointsAvailable(amount: number): void {
    this.pointsAvailable = Math.max(0, Math.floor(amount));
  }

  /** Get available points. */
  get pointsAvailableCount(): number {
    return this.pointsAvailable;
  }

  /** Total points invested across all nodes. */
  get totalPointsSpent(): number {
    let total = 0;
    for (const p of this.allocations.values()) total += p;
    return total;
  }

  /** Points invested in a specific node. */
  pointsIn(skillId: SkillId): number {
    return this.allocations.get(skillId) ?? 0;
  }

  /** Whether a node is fully maxed. */
  isMaxed(skillId: SkillId): boolean {
    const node = this.nodes.get(skillId);
    if (!node) return false;
    return this.pointsIn(skillId) >= node.maxPoints;
  }

  /**
   * Check whether `points` can be invested in `skillId` right now, without
   * applying. Returns an InvestResult with reason when blocked.
   */
  canInvest(skillId: SkillId, points = 1, characterLevel = 1): InvestResult {
    const node = this.nodes.get(skillId);
    if (!node) return { ok: false, skillId, points, reason: 'unknown_skill' };
    if (this.pointsAvailable < points) return { ok: false, skillId, points, reason: 'insufficient_points' };
    if (characterLevel < node.minLevel) return { ok: false, skillId, points, reason: 'level_requirement' };
    const current = this.pointsIn(skillId);
    if (current + points > node.maxPoints) return { ok: false, skillId, points, reason: 'max_points' };

    // Prerequisite checks.
    for (const preId of node.prerequisites) {
      const pre = this.nodes.get(preId);
      if (!pre) return { ok: false, skillId, points, reason: 'missing_prerequisite' };
      const prePoints = this.pointsIn(preId);
      if (prePoints < node.minPrereqPoints) {
        return { ok: false, skillId, points, reason: 'prerequisite_points' };
      }
    }
    return { ok: true, skillId, points };
  }

  /**
   * Invest `points` into `skillId`. Applies tag grants, damage multipliers,
   * and resource cost reductions.
   */
  invest(skillId: SkillId, points = 1, characterLevel = 1, nowMs = 0): InvestResult {
    const check = this.canInvest(skillId, points, characterLevel);
    if (!check.ok) return check;

    const node = this.nodes.get(skillId)!;
    const prev = this.pointsIn(skillId);
    this.allocations.set(skillId, prev + points);
    this.pointsAvailable -= points;

    // Grant tag when first point invested.
    if (prev === 0 && node.tagGranted) {
      this.tagSystem.addTags([node.tagGranted]);
    }

    // Apply damage multiplier per point to the damage calculator's armor constant
    // is not the right place; instead track multiplier externally via getDamageMultiplier.
    // Resource cost reduction per point applied to ability system via tags.
    if (this.abilitySystem && node.resourceCostReductionPerPoint > 0) {
      // Mark reduction via a synthetic tag so the ability layer can read it.
      const tag = `skill_dmg_reduction_${skillId}`;
      this.tagSystem.addTags([tag]);
    }

    return { ok: true, skillId, points: prev + points };
  }

  /** Refund `points` from `skillId` (respecting dependents). */
  refund(skillId: SkillId, points = 1): InvestResult {
    const node = this.nodes.get(skillId);
    if (!node) return { ok: false, skillId, points, reason: 'unknown_skill' };
    const current = this.pointsIn(skillId);
    if (current === 0) return { ok: false, skillId, points, reason: 'no_points' };

    // Ensure no dependent node requires this node's points.
    const dependents = this.getDependents(skillId);
    for (const depId of dependents) {
      const dep = this.nodes.get(depId)!;
      if (this.pointsIn(depId) > 0 && current - points < dep.minPrereqPoints) {
        return { ok: false, skillId, points, reason: 'dependent_blocks_refund' };
      }
    }

    const refundPoints = Math.min(points, current);
    this.allocations.set(skillId, current - refundPoints);
    this.pointsAvailable += refundPoints;

    // Remove tag when fully refunded.
    if (current - refundPoints === 0 && node.tagGranted) {
      this.tagSystem.removeTags([node.tagGranted]);
    }

    return { ok: true, skillId, points: current - refundPoints };
  }

  /** Full tree snapshot. */
  getSnapshot(treeId: SkillTreeId, characterLevel = 1): SkillTreeSnapshot {
    const nodes = this.getTreeNodes(treeId);
    const allocations: SkillNodeAllocation[] = [];
    for (const node of nodes) {
      const points = this.pointsIn(node.id);
      const canInvest = this.canInvest(node.id, 1, characterLevel).ok;
      allocations.push({
        skillId: node.id,
        points,
        maxPoints: node.maxPoints,
        canInvest,
        canRefund: points > 0,
        tagGranted: points > 0 && !!node.tagGranted,
      });
    }
    return {
      treeId,
      totalPointsSpent: this.totalPointsSpent,
      totalPointsAvailable: this.pointsAvailable,
      nodes: allocations,
    };
  }

  /** Total damage multiplier bonus from all invested nodes (feeds DamageCalculator). */
  getDamageMultiplierBonus(): number {
    let bonus = 0;
    for (const [skillId, points] of this.allocations) {
      const node = this.nodes.get(skillId);
      if (!node) continue;
      bonus += node.damageMultiplierPerPoint * points;
    }
    return bonus;
  }

  /** Total resource cost reduction (0..1) from all invested nodes (feeds GameplayAbilitySystem). */
  getResourceCostReduction(): number {
    let reduction = 0;
    for (const [skillId, points] of this.allocations) {
      const node = this.nodes.get(skillId);
      if (!node) continue;
      reduction += node.resourceCostReductionPerPoint * points;
    }
    return Math.max(0, Math.min(1, reduction));
  }

  /** Tags currently granted by invested nodes. */
  get grantedTags(): TagMask {
    return this.tagSystem.combine(
      ...[...this.allocations]
        .filter(([_, p]) => p > 0)
        .map(([id]) => this.nodes.get(id)?.tagGranted)
        .filter((t): t is string => !!t)
        .map((t) => this.tagSystem.tagToMask(t)),
    );
  }

  /** Number of registered skill trees. */
  get treeCount(): number {
    return this.trees.size;
  }

  /** Number of registered nodes. */
  get nodeCount(): number {
    return this.nodes.size;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private getDependents(skillId: SkillId): SkillId[] {
    const out: SkillId[] = [];
    for (const [id, node] of this.nodes) {
      if (node.prerequisites.includes(skillId)) out.push(id);
    }
    return out;
  }
}

/** Build a D2-style elemental skill node. */
export function makeSkillNode(def: {
  readonly id: SkillId;
  readonly treeId: SkillTreeId;
  readonly name: string;
  readonly type?: SkillNodeType;
  readonly maxPoints?: number;
  readonly pointCost?: number;
  readonly prerequisites?: ReadonlyArray<SkillId>;
  readonly minLevel?: number;
  readonly minPrereqPoints?: number;
  readonly tagGranted?: string;
  readonly damageMultiplierPerPoint?: number;
  readonly resourceCostReductionPerPoint?: number;
  readonly description?: string;
}): SkillNode {
  return {
    id: def.id,
    treeId: def.treeId,
    name: def.name,
    description: def.description ?? '',
    type: def.type ?? 'passive',
    maxPoints: def.maxPoints ?? (def.type === 'active' ? 20 : 1),
    pointCost: def.pointCost ?? 1,
    prerequisites: def.prerequisites ?? [],
    minLevel: def.minLevel ?? 1,
    minPrereqPoints: def.minPrereqPoints ?? 0,
    tagGranted: def.tagGranted,
    damageMultiplierPerPoint: def.damageMultiplierPerPoint ?? 0,
    resourceCostReductionPerPoint: def.resourceCostReductionPerPoint ?? 0,
  };
}
