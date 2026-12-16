/**
 * Gathering / production skills: woodcutting, mining, fishing, cooking,
 * crafting — with resource nodes, level gates, XP and respawn.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `skillBuild.ts` owns combat skill evolution (level/xp/mastery/evolution
 * nodes). There were no gathering/production skills with resource nodes and
 * XP gains — the other half of the core MMO loop. This module adds five
 * skills only (YAGNI on Runescape's 20+), a deterministic XP curve, and
 * node-level gating.
 *
 * Import-free: no engine, no THREE, no clock. `nowMs` is injected so a test
 * can pin the respawn boundary. Item grants and XP awards are returned as
 * data; the caller applies them to its inventory/character. The one import
 * is the shared night window (`isNightTime`) — the boundary lives there once
 * so "night" cannot mean two different hour ranges on two sides of the wire.
 */

import { isNightTime } from '../world/time-of-day';

export type GatheringSkillId =
  | 'woodcutting'
  | 'mining'
  | 'fishing'
  | 'cooking'
  | 'crafting';

/** All five gathering/production skills — one owner of the skill axis. */
export const GATHERING_SKILL_IDS: readonly GatheringSkillId[] = [
  'woodcutting',
  'mining',
  'fishing',
  'cooking',
  'crafting',
];

export function isGatheringSkillId(id: string): id is GatheringSkillId {
  return GATHERING_SKILL_IDS.includes(id as GatheringSkillId);
}

export interface ResourceYield {
  readonly itemId: string;
  readonly count: number;
}

export interface ResourceNode {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly skillId: GatheringSkillId;
  /** The skill level required to gather this node. */
  readonly levelRequired: number;
  /** Milliseconds before the node can be gathered again. */
  readonly respawnMs: number;
  /** What the node pays out on a successful gather. */
  readonly yields: readonly ResourceYield[];
  /**
   * E2: night-only nodes (cursed eel, moonflower) can be gathered only in
   * the shared 21:00–05:00 window. The caller passes the authoritative world
   * hour; without one the gather REFUSES — a night node that yields at noon
   * when the clock is unknown is the failure, not the refusal.
   */
  readonly nightOnly?: boolean;
}

/** One player's progress in one skill. */
export interface GatheringSkillProgress {
  readonly skillId: GatheringSkillId;
  readonly level: number;
  readonly experience: number;
}

/** XP required, in total, to reach `level`. Level 1 costs 0; the curve is
 *  monotonic so a player never loses levels by gaining XP. */
export function xpForLevel(level: number): number {
  const clamped = Math.max(1, Math.floor(level));
  return Math.floor(50 * clamped * (clamped - 1));
}

/** The highest level whose total-XP cost is at most `xp`. */
export function levelForXP(xp: number): number {
  const total = Math.max(0, Math.floor(xp));
  let level = 1;
  while (xpForLevel(level + 1) <= total) level += 1;
  return level;
}

/** Fixed XP granted per successful gather, scaled by the node's gate. */
export function xpForGather(node: ResourceNode): number {
  return Math.floor(25 + node.levelRequired * 5);
}

export interface GatheringSkillState {
  /** playerId -> skillId -> progress. */
  readonly progress: Map<string, Map<GatheringSkillId, GatheringSkillProgress>>;
  /** nodeId -> { node, availableAt }. */
  readonly nodes: Map<string, { readonly node: ResourceNode; readonly availableAt: number }>;
}

export function createGatheringState(nodes: readonly ResourceNode[]): GatheringSkillState {
  const nodesById = new Map<string, { readonly node: ResourceNode; readonly availableAt: number }>();
  for (const node of nodes) {
    nodesById.set(node.id, { node, availableAt: 0 });
  }
  return { progress: new Map(), nodes: nodesById };
}

export function getProgress(
  state: GatheringSkillState,
  playerId: string,
  skillId: GatheringSkillId,
): GatheringSkillProgress {
  const bySkill = state.progress.get(playerId);
  const existing = bySkill?.get(skillId);
  if (existing) return existing;
  return { skillId, level: 1, experience: 0 };
}

export function getNode(state: GatheringSkillState, nodeId: string): ResourceNode | null {
  return state.nodes.get(nodeId)?.node ?? null;
}

export type GatherRejection =
  | 'unknown-node'
  | 'node-on-cooldown'
  | 'level-too-low'
  | 'night-only'
  | 'invalid-skill';

export interface GatherResult {
  readonly ok: boolean;
  readonly reason?: GatherRejection;
  /** What the node yields, to be applied to the player's inventory by the caller. */
  readonly yields: readonly ResourceYield[];
  /** XP granted to the node's skill (zero on refusal). */
  readonly xpGained: number;
  /** The player's new level in the gathered skill (unchanged on refusal). */
  readonly level: number;
}

/**
 * Gather a node. Pure and clock-injected: refuses unknown nodes, nodes on
 * cooldown, and players below the node's level gate. On success grants the
 * yields and XP, levels up if the XP curve is crossed, and puts the node on
 * its respawn timer.
 */
export function gather(
  state: GatheringSkillState,
  playerId: string,
  nodeId: string,
  nowMs: number,
  worldHour?: number,
): { result: GatherResult; nextState: GatheringSkillState } {
  const entry = state.nodes.get(nodeId);
  if (!entry) {
    return {
      result: { ok: false, reason: 'unknown-node', yields: [], xpGained: 0, level: 1 },
      nextState: state,
    };
  }
  const { node } = entry;
  if (node.nightOnly) {
    const hour = typeof worldHour === 'number' && Number.isFinite(worldHour) ? worldHour : Number.NaN;
    const atNight = Number.isFinite(hour) && isNightTime(hour);
    if (!atNight) {
      return {
        result: {
          ok: false,
          reason: 'night-only',
          yields: [],
          xpGained: 0,
          level: getProgress(state, playerId, node.skillId).level,
        },
        nextState: state,
      };
    }
  }
  if (nowMs < entry.availableAt) {
    return {
      result: {
        ok: false,
        reason: 'node-on-cooldown',
        yields: [],
        xpGained: 0,
        level: getProgress(state, playerId, node.skillId).level,
      },
      nextState: state,
    };
  }

  const progress = getProgress(state, playerId, node.skillId);
  if (progress.level < node.levelRequired) {
    return {
      result: {
        ok: false,
        reason: 'level-too-low',
        yields: [],
        xpGained: 0,
        level: progress.level,
      },
      nextState: state,
    };
  }

  const xpGained = xpForGather(node);
  const nextXP = progress.experience + xpGained;
  const nextLevel = levelForXP(nextXP);
  const nextProgress: GatheringSkillProgress = {
    skillId: node.skillId,
    level: nextLevel,
    experience: nextXP,
  };

  const nextProgressByPlayer = new Map(state.progress);
  let bySkill = nextProgressByPlayer.get(playerId);
  if (!bySkill) {
    bySkill = new Map();
    nextProgressByPlayer.set(playerId, bySkill);
  }
  bySkill.set(node.skillId, nextProgress);

  const nextNodes = new Map(state.nodes);
  nextNodes.set(nodeId, { node, availableAt: nowMs + node.respawnMs });

  const result: GatherResult = {
    ok: true,
    yields: [...node.yields],
    xpGained,
    level: nextLevel,
  };
  const nextState: GatheringSkillState = {
    progress: nextProgressByPlayer,
    nodes: nextNodes,
  };
  return { result, nextState };
}

/**
 * Grant XP to a skill outside a node gather (crafting, E3). Same copy-on-write
 * state transition as `gather`, so there is exactly one place progression
 * arithmetic lives.
 */
export function grantGatheringXp(
  state: GatheringSkillState,
  playerId: string,
  skillId: GatheringSkillId,
  xpGained: number,
): { nextState: GatheringSkillState; level: number; experience: number } {
  const progress = getProgress(state, playerId, skillId);
  const safeXp = Number.isFinite(xpGained) && xpGained > 0 ? Math.floor(xpGained) : 0;
  const experience = progress.experience + safeXp;
  const level = levelForXP(experience);

  const nextProgressByPlayer = new Map(state.progress);
  let bySkill = nextProgressByPlayer.get(playerId);
  if (!bySkill) {
    bySkill = new Map();
    nextProgressByPlayer.set(playerId, bySkill);
  }
  bySkill.set(skillId, { skillId, level, experience });
  return {
    nextState: { progress: nextProgressByPlayer, nodes: state.nodes },
    level,
    experience,
  };
}

// ── Authored Aurelia nodes (E3) ─────────────────────────────────────────────
//
// Positions anchor on real authored places: the lake fishing spots at the
// spec'd AureliaLake point (-140, 320), the mining veins by the Bergkloster
// mountain waypoint (180, 940), the herb meadows by Willowmere (-318, 268)
// and Verdant Hollow (356, 292). The server validates distance to the node
// before gathering, so these are places a player must actually stand at.

export const AURELIA_GATHERING_NODES: readonly ResourceNode[] = [
  { id: 'node_lake_bass_1', x: -140, z: 320, skillId: 'fishing', levelRequired: 1, respawnMs: 30_000, yields: [{ itemId: 'silver_bass', count: 2 }] },
  { id: 'node_lake_bass_2', x: -126, z: 338, skillId: 'fishing', levelRequired: 1, respawnMs: 30_000, yields: [{ itemId: 'silver_bass', count: 2 }] },
  { id: 'node_lake_bass_3', x: -154, z: 306, skillId: 'fishing', levelRequired: 1, respawnMs: 30_000, yields: [{ itemId: 'silver_bass', count: 3 }] },
  { id: 'node_lake_carp', x: -140, z: 320, skillId: 'fishing', levelRequired: 3, respawnMs: 120_000, yields: [{ itemId: 'gold_carp', count: 1 }] },
  { id: 'node_lake_eel', x: -146, z: 326, skillId: 'fishing', levelRequired: 2, respawnMs: 180_000, nightOnly: true, yields: [{ itemId: 'cursed_eel', count: 1 }] },
  { id: 'node_ridge_iron_1', x: 196, z: 952, skillId: 'mining', levelRequired: 1, respawnMs: 45_000, yields: [{ itemId: 'iron_ore', count: 2 }] },
  { id: 'node_ridge_iron_2', x: 184, z: 944, skillId: 'mining', levelRequired: 1, respawnMs: 45_000, yields: [{ itemId: 'iron_ore', count: 3 }] },
  { id: 'node_ridge_starsteel', x: 168, z: 928, skillId: 'mining', levelRequired: 3, respawnMs: 300_000, yields: [{ itemId: 'starsteel_shard', count: 1 }] },
  { id: 'node_meadow_sunroot_1', x: -306, z: 280, skillId: 'woodcutting', levelRequired: 1, respawnMs: 40_000, yields: [{ itemId: 'sunroot', count: 2 }] },
  { id: 'node_meadow_sunroot_2', x: -330, z: 256, skillId: 'woodcutting', levelRequired: 1, respawnMs: 40_000, yields: [{ itemId: 'sunroot', count: 3 }] },
  { id: 'node_hollow_moonflower', x: 368, z: 304, skillId: 'woodcutting', levelRequired: 2, respawnMs: 240_000, nightOnly: true, yields: [{ itemId: 'moonflower', count: 2 }] },
];
