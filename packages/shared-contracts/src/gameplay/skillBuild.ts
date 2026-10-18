/**
 * Skill Build — shared contracts for the data-driven skill evolution layer.
 *
 * This sits NEXT TO the existing systems:
 * - `progression.ts` owns the VIT/AGI/TEC/FOC attribute tree (passive stats).
 * - `tropical-horror-skills.ts` owns the seven authored tropical horror skills.
 * - `AbilitySystem` owns cast execution, cooldowns, projectiles, AoE.
 *
 * This file owns the CONTRACTS only: skill ids, the evolution graph shape,
 * the resolved build DTO, and the cast intent. No behaviour lives here.
 */

export type SkillId = string & { readonly __skillBrand: unique symbol };
export type EvolutionNodeId = string & { readonly __evolutionNodeBrand: unique symbol };

/**
 * A single evolution node in a skill's directed graph.
 * A node represents an evolution, an upgrade, or a modifier choice.
 */
export interface EvolutionNode {
  readonly id: EvolutionNodeId;
  readonly skillId: SkillId;

  /** Minimum skill level to unlock this node. */
  readonly requiredSkillLevel: number;
  /** Minimum mastery to unlock this node. */
  readonly requiredMastery: number;
  /** Nodes that must be unlocked first. Empty = root node. */
  readonly prerequisites: readonly EvolutionNodeId[];
  /** If set, choosing this node locks all other nodes in the same group. */
  readonly exclusiveGroup?: string;
  /** Modifier ids this node applies to the resolved build. */
  readonly modifierIds: readonly string[];
}

/**
 * Immutable skill definition. Lives in the DataRegistry, shared by client
 * (preview / resolver) and server (validation). Never copied per player.
 */
export type SkillDefinition = SkillDefinitionEntry;

export interface SkillProgress {
  readonly skillId: SkillId;
  readonly level: number;
  readonly experience: number;
  readonly mastery: number;
  readonly allocatedPoints: number;
  readonly unlockedEvolutionIds: readonly EvolutionNodeId[];
  readonly selectedModifierIds: readonly string[];
}

/**
 * Computed runtime configuration. Not the persistent source of truth — can be
 * regenerated from Definition + Progress at any time. Invalidated by build
 * revision when the player changes selections.
 */
export interface ResolvedSkill {
  readonly skillId: SkillId;
  readonly revision: number;

  /** Delivery type — decides which AbilitySystem execution path runs. */
  readonly deliveryType: 'projectile' | 'hitscan' | 'area' | 'beam' | 'self' | 'summon';

  readonly castTimeMs: number;
  readonly manaCost: number;
  readonly cooldownMs: number;
  readonly damage: number;
  readonly range: number;

  readonly projectileSpeed: number;
  readonly projectileRadius: number;
  readonly projectileCount: number;
  readonly areaRadius: number;
  readonly durationMs: number;

  /** Behaviour modifier ids (e.g. 'cast-while-moving', 'homing'). */
  readonly behaviorIds: readonly string[];
}

/**
 * Client intent sent to the server. The server decides whether the cast is
 * legal and what actually happens.
 */
export interface CastSkillIntent {
  readonly skillId: SkillId;
  readonly targetPosition?: { readonly x: number; readonly y: number; readonly z: number };
  readonly targetEntityId?: string;
}

export interface CastSkillResult {
  readonly skillId: SkillId;
  readonly success: boolean;
  readonly reason?: string;
  readonly cooldownUntilMs: number;
  /** Neuer Skill-Level nach diesem Cast (null wenn kein Level-Up). */
  readonly newLevel?: number;
  /** Neue verfügbare Skillpunkte nach diesem Cast. */
  readonly newPoints?: number;
  /** Neue Gesamt-XP für diesen Skill. */
  readonly newXp?: number;
}

/**
 * Skill modifiers — the behaviour-altering building blocks of an evolution.
 * Each modifier is data only; the AbilitySystem interprets them at cast time.
 *
 * Numeric modifiers stack additively on top of scaled base values.
 * Behaviour modifiers change *how* a skill is cast (mobile, echo, persistent…).
 * Trigger modifiers chain skills off hits, kills, dodges, etc.
 */
export type BuildModifier =
  | { readonly type: 'cast-while-moving' }
  | { readonly type: 'cast-time-multiplier'; readonly value: number }
  | { readonly type: 'cooldown-multiplier'; readonly value: number }
  | { readonly type: 'mana-cost-multiplier'; readonly value: number }
  | { readonly type: 'damage-multiplier'; readonly value: number }
  | { readonly type: 'projectile-speed-multiplier'; readonly value: number }
  | { readonly type: 'projectile-size-multiplier'; readonly value: number }
  | { readonly type: 'projectile-count'; readonly amount: number }
  | { readonly type: 'projectile-homing'; readonly strength: number }
  | { readonly type: 'projectile-piercing' }
  | { readonly type: 'area-radius-multiplier'; readonly value: number }
  | { readonly type: 'duration-multiplier'; readonly value: number }
  | { readonly type: 'move-speed-bonus'; readonly value: number }
  | { readonly type: 'mana-regen-bonus'; readonly value: number }
  | { readonly type: 'life-steal-bonus'; readonly value: number }
  | { readonly type: 'cast-on-hit'; readonly chance: number; readonly skillId: SkillId }
  | { readonly type: 'cast-on-kill'; readonly skillId: SkillId }
  | { readonly type: 'cast-on-dodge'; readonly skillId: SkillId }
  | { readonly type: 'echo-cast'; readonly delayMs: number; readonly maxEchoes: number }
  | { readonly type: 'persistent-casting'; readonly manaPerTick: number; readonly tickMs: number }
  | { readonly type: 'autonomous-casting'; readonly skillId: SkillId; readonly intervalMs: number }
  | { readonly type: 'skill-replication'; readonly replicaCount: number; readonly spreadMs: number }
  | { readonly type: 'skill-absorption'; readonly absorbTags: readonly string[] }
  | { readonly type: 'spirit-walk'; readonly untargetableMs: number; readonly moveSpeedBonus: number }
  | { readonly type: 'cursed-one-hp'; readonly deathTouch: boolean; readonly deathTouchRange: number }
  | { readonly type: 'shadow-clone'; readonly cloneCount: number; readonly cloneLifetimeMs: number }
  | { readonly type: 'root-field'; readonly radius: number; readonly durationMs: number }
  | { readonly type: 'storm-field'; readonly radius: number; readonly tickIntervalMs: number }
  | { readonly type: 'snowstorm-field'; readonly radius: number; readonly freezeMs: number }
  | { readonly type: 'laser-hitscan'; readonly range: number; readonly instantGib: boolean }
  | { readonly type: 'poison-seed'; readonly rootMs: number; readonly explosionRadius: number }
  | { readonly type: 'movement-recoil'; readonly force: number; readonly direction: 'backward' | 'aim' }
  | { readonly type: 'air-reset'; readonly onSkillTags: readonly string[] }
  | { readonly type: 'cast-preserves-momentum' }
  | { readonly type: 'untargetable'; readonly durationMs: number };

/**
 * Movement techniques — separate from skills but synergetic with them.
 * Double Jump, Airwalk, Air Push, Air Reset, Air Recoil.
 */
export interface MovementTechnique {
  readonly id: string;
  readonly name: string;
  readonly unlockSkillId?: SkillId;
  readonly maxJumps?: number;
  readonly airDashForce?: number;
  readonly airPushForce?: number;
  readonly airwalkEnabled?: boolean;
}

export interface MovementState {
  readonly entityId: string;
  readonly jumpsRemaining: number;
  readonly airDashAvailable: boolean;
  readonly airwalking: boolean;
  readonly spiritWalking: boolean;
  readonly lastAirActionTime: number;
  readonly velocity: { readonly x: number; readonly y: number; readonly z: number };
}

/**
 * ── Skill definitions ──
 *
 * Base values for every active skill. Lives in shared contracts so client
 * (resolver preview) and server (cast validation) read identical numbers.
 * Evolutions are separate data — see `EVOLUTION_GRAPHS` below.
 */

export interface SkillDeliveryConfig {
  readonly type: 'projectile' | 'hitscan' | 'area' | 'self' | 'summon';
  readonly projectileSpeed?: number;
  readonly projectileRadius?: number;
  readonly projectileCount?: number;
  readonly areaRadius?: number;
  readonly durationMs?: number;
}

export interface SkillDefinitionEntry {
  readonly id: SkillId;
  readonly tags: readonly string[];
  /** Optional tome tag required to cast. Undefined = any player can cast. */
  readonly requiredTomeTag?: string;
  readonly base: {
    readonly castTimeMs: number;
    readonly manaCost: number;
    readonly cooldownMs: number;
    readonly damage: number;
    readonly range: number;
  };
  readonly delivery: SkillDeliveryConfig;
  readonly maxLevel: number;
}

/** All authored active skills. Additional skills are added here, not in code. */
export const SKILL_DEFINITIONS: readonly SkillDefinitionEntry[] = [
  {
    id: 'fireball' as SkillId,
    tags: ['fire', 'projectile'],
    requiredTomeTag: 'tome_fireball',
    base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
    delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
    maxLevel: 140,
  },
  {
    id: 'storm' as SkillId,
    tags: ['lightning', 'area'],
    requiredTomeTag: 'tome_storm',
    base: { castTimeMs: 2000, manaCost: 40, cooldownMs: 8000, damage: 45, range: 60 },
    delivery: { type: 'area', areaRadius: 12, durationMs: 6000 },
    maxLevel: 140,
  },
  {
    id: 'shadow-clone' as SkillId,
    tags: ['shadow', 'summon'],
    requiredTomeTag: 'tome_shadow_clone',
    base: { castTimeMs: 1000, manaCost: 60, cooldownMs: 20000, damage: 0, range: 15 },
    delivery: { type: 'summon', durationMs: 30000 },
    maxLevel: 140,
  },
  {
    id: 'poison-seed' as SkillId,
    tags: ['nature', 'area'],
    requiredTomeTag: 'tome_poison_seed',
    base: { castTimeMs: 800, manaCost: 30, cooldownMs: 6000, damage: 20, range: 30 },
    delivery: { type: 'area', areaRadius: 5, durationMs: 2000 },
    maxLevel: 140,
  },
  {
    id: 'laser-bolt' as SkillId,
    tags: ['lightning', 'hitscan'],
    requiredTomeTag: 'tome_laser_bolt',
    base: { castTimeMs: 600, manaCost: 35, cooldownMs: 1500, damage: 200, range: 500 },
    delivery: { type: 'hitscan' },
    maxLevel: 140,
  },
  {
    id: 'root-grasp' as SkillId,
    tags: ['nature', 'area', 'control'],
    requiredTomeTag: 'tome_root_grasp',
    base: { castTimeMs: 1000, manaCost: 45, cooldownMs: 12000, damage: 10, range: 40 },
    delivery: { type: 'area', areaRadius: 30, durationMs: 5000 },
    maxLevel: 140,
  },
  {
    id: 'snowstorm' as SkillId,
    tags: ['frost', 'area'],
    requiredTomeTag: 'tome_snowstorm',
    base: { castTimeMs: 1500, manaCost: 50, cooldownMs: 10000, damage: 15, range: 50 },
    delivery: { type: 'area', areaRadius: 60, durationMs: 10000 },
    maxLevel: 140,
  },
  {
    id: 'spirit-walk' as SkillId,
    tags: ['shadow', 'movement'],
    requiredTomeTag: 'tome_spirit_walk',
    base: { castTimeMs: 500, manaCost: 40, cooldownMs: 15000, damage: 0, range: 0 },
    delivery: { type: 'self', durationMs: 4000 },
    maxLevel: 140,
  },
  {
    id: 'curse-of-one' as SkillId,
    tags: ['shadow', 'curse'],
    requiredTomeTag: 'tome_curse_of_one',
    base: { castTimeMs: 1200, manaCost: 80, cooldownMs: 60000, damage: 0, range: 25 },
    delivery: { type: 'self', durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'frost-nova' as SkillId,
    tags: ['frost', 'area'],
    requiredTomeTag: 'tome_frost_nova',
    base: { castTimeMs: 800, manaCost: 40, cooldownMs: 8000, damage: 30, range: 10 },
    delivery: { type: 'area', areaRadius: 8, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'arcane-volley' as SkillId,
    tags: ['arcane', 'projectile'],
    requiredTomeTag: 'tome_arcane_volley',
    base: { castTimeMs: 700, manaCost: 20, cooldownMs: 1000, damage: 25, range: 35 },
    delivery: { type: 'projectile', projectileSpeed: 28, projectileRadius: 0.4, projectileCount: 3 },
    maxLevel: 140,
  },
  {
    id: 'void-rift' as SkillId,
    tags: ['void', 'area', 'curse'],
    requiredTomeTag: 'tome_void_rift',
    base: { castTimeMs: 1600, manaCost: 55, cooldownMs: 14000, damage: 50, range: 45 },
    delivery: { type: 'area', areaRadius: 10, durationMs: 8000 },
    maxLevel: 140,
  },
  {
    id: 'blood-pact' as SkillId,
    tags: ['blood', 'self', 'curse'],
    requiredTomeTag: 'tome_blood_pact',
    base: { castTimeMs: 400, manaCost: 0, cooldownMs: 30000, damage: 0, range: 0 },
    delivery: { type: 'self', durationMs: 15000 },
    maxLevel: 140,
  },
  {
    id: 'light-burst' as SkillId,
    tags: ['light', 'area', 'holy'],
    requiredTomeTag: 'tome_light_burst',
    base: { castTimeMs: 900, manaCost: 35, cooldownMs: 9000, damage: 35, range: 20 },
    delivery: { type: 'area', areaRadius: 9, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'earth-shatter' as SkillId,
    tags: ['earth', 'area', 'control'],
    requiredTomeTag: 'tome_earth_shatter',
    base: { castTimeMs: 1100, manaCost: 45, cooldownMs: 11000, damage: 40, range: 30 },
    delivery: { type: 'area', areaRadius: 14, durationMs: 3000 },
    maxLevel: 140,
  },
  {
    id: 'necrotic-touch' as SkillId,
    tags: ['shadow', 'melee', 'curse'],
    requiredTomeTag: 'tome_necrotic_touch',
    base: { castTimeMs: 600, manaCost: 30, cooldownMs: 4000, damage: 55, range: 2 },
    delivery: { type: 'projectile', projectileSpeed: 15, projectileRadius: 0.5, projectileCount: 1 },
    maxLevel: 140,
  },
  {
    id: 'celestial-arrow' as SkillId,
    tags: ['light', 'projectile', 'hitscan'],
    requiredTomeTag: 'tome_celestial_arrow',
    base: { castTimeMs: 500, manaCost: 25, cooldownMs: 800, damage: 35, range: 45 },
    delivery: { type: 'projectile', projectileSpeed: 32, projectileRadius: 0.3, projectileCount: 1 },
    maxLevel: 140,
  },
  {
    id: 'void-step' as SkillId,
    tags: ['void', 'movement', 'shadow'],
    requiredTomeTag: 'tome_void_step',
    base: { castTimeMs: 400, manaCost: 35, cooldownMs: 12000, damage: 0, range: 0 },
    delivery: { type: 'self', durationMs: 3000 },
    maxLevel: 140,
  },
];

export function resolveSkillDefinition(skillId: SkillId): SkillDefinitionEntry | null {
  for (const def of SKILL_DEFINITIONS) {
    if (def.id === skillId) return def;
  }
  return null;
}

/**
 * ── Evolution graphs ──
 *
 * One graph per skill. Nodes group modifiers into exclusive choices at
 * milestone levels (20 / 50 / 70 / 90 / 110 / 125 / 140). Picking one node in
 * an exclusive group locks the others.
 */

export interface EvolutionGraph {
  readonly skillId: SkillId;
  readonly nodes: readonly EvolutionNode[];
  readonly milestones: readonly EvolutionMilestone[];
}

export interface EvolutionMilestone {
  readonly level: number;
  readonly exclusiveGroup?: string;
  readonly modifiers: readonly BuildModifier[];
}

const fireballNodes: EvolutionNode[] = [
  { id: 'fb_rapid' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'fb_tier1', modifierIds: ['rapid-fire'] },
  { id: 'fb_homing' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'fb_tier1', modifierIds: ['homing'] },
  { id: 'fb_explosive' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'fb_tier1', modifierIds: ['explosive-fireball'] },
  { id: 'fb_multicast' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['fb_rapid' as EvolutionNodeId], exclusiveGroup: 'fb_tier2', modifierIds: ['multicast'] },
  { id: 'fb_echo' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['fb_homing' as EvolutionNodeId], exclusiveGroup: 'fb_tier2', modifierIds: ['echo-cast'] },
  { id: 'fb_persistent' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 90, requiredMastery: 75, prerequisites: ['fb_explosive' as EvolutionNodeId], exclusiveGroup: 'fb_tier3', modifierIds: ['persistent-fire-zone'] },
  { id: 'fb_soulseeker' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 110, requiredMastery: 90, prerequisites: ['fb_homing' as EvolutionNodeId], exclusiveGroup: 'fb_tier3', modifierIds: ['soul-seeker'] },
  { id: 'fb_meteor' as EvolutionNodeId, skillId: 'fireball' as SkillId, requiredSkillLevel: 140, requiredMastery: 120, prerequisites: ['fb_persistent' as EvolutionNodeId], exclusiveGroup: 'fb_final', modifierIds: [] },
];

const fireballMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'projectile-speed-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'area-radius-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
];

const frostNovaNodes: EvolutionNode[] = [
  { id: 'fn_widen' as EvolutionNodeId, skillId: 'frost-nova' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'fn_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'fn_chain' as EvolutionNodeId, skillId: 'frost-nova' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'fn_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'fn_persistent' as EvolutionNodeId, skillId: 'frost-nova' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['fn_widen' as EvolutionNodeId], exclusiveGroup: 'fn_tier2', modifierIds: ['persistent-casting'] },
];

const frostNovaMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'frost-nova' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 800, maxEchoes: 1 }] as BuildModifier[] },
];

const stormNodes: EvolutionNode[] = [
  { id: 'st_widen' as EvolutionNodeId, skillId: 'storm' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'st_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'st_chain' as EvolutionNodeId, skillId: 'storm' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'st_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'st_persistent' as EvolutionNodeId, skillId: 'storm' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['st_widen' as EvolutionNodeId], exclusiveGroup: 'st_tier2', modifierIds: ['persistent-casting'] },
  { id: 'st_moving' as EvolutionNodeId, skillId: 'storm' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['st_chain' as EvolutionNodeId], exclusiveGroup: 'st_tier3', modifierIds: ['cast-while-moving'] },
];

const stormMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'storm' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 1000, maxEchoes: 1 }] as BuildModifier[] },
];

const shadowCloneNodes: EvolutionNode[] = [
  { id: 'sc_army' as EvolutionNodeId, skillId: 'shadow-clone' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'sc_tier1', modifierIds: ['shadow-clone'] },
  { id: 'sc_autonomous' as EvolutionNodeId, skillId: 'shadow-clone' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['sc_army' as EvolutionNodeId], exclusiveGroup: 'sc_tier2', modifierIds: ['autonomous-casting'] },
];

const shadowCloneMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'shadow-clone' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 800, maxEchoes: 1 }] as BuildModifier[] },
];

const poisonSeedNodes: EvolutionNode[] = [
  { id: 'ps_explode' as EvolutionNodeId, skillId: 'poison-seed' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ps_tier1', modifierIds: ['explosive-fireball'] },
  { id: 'ps_root' as EvolutionNodeId, skillId: 'poison-seed' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ps_tier1', modifierIds: ['root-field'] },
  { id: 'ps_persistent' as EvolutionNodeId, skillId: 'poison-seed' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['ps_root' as EvolutionNodeId], exclusiveGroup: 'ps_tier2', modifierIds: ['persistent-casting'] },
];

const poisonSeedMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'poison-seed' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 900, maxEchoes: 1 }] as BuildModifier[] },
];

const laserBoltNodes: EvolutionNode[] = [
  { id: 'lb_pierce' as EvolutionNodeId, skillId: 'laser-bolt' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'lb_tier1', modifierIds: ['projectile-piercing'] },
  { id: 'lb_homing' as EvolutionNodeId, skillId: 'laser-bolt' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'lb_tier1', modifierIds: ['homing'] },
  { id: 'lb_echo' as EvolutionNodeId, skillId: 'laser-bolt' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['lb_pierce' as EvolutionNodeId], exclusiveGroup: 'lb_tier2', modifierIds: ['echo-cast'] },
];

const laserBoltMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-kill', skillId: 'laser-bolt' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 300 }] as BuildModifier[] },
];

const rootGraspNodes: EvolutionNode[] = [
  { id: 'rg_widen' as EvolutionNodeId, skillId: 'root-grasp' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'rg_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'rg_chain' as EvolutionNodeId, skillId: 'root-grasp' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'rg_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'rg_persistent' as EvolutionNodeId, skillId: 'root-grasp' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['rg_widen' as EvolutionNodeId], exclusiveGroup: 'rg_tier2', modifierIds: ['persistent-casting'] },
];

const rootGraspMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'root-grasp' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 800, maxEchoes: 1 }] as BuildModifier[] },
];

const snowstormNodes: EvolutionNode[] = [
  { id: 'ss_freeze' as EvolutionNodeId, skillId: 'snowstorm' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ss_tier1', modifierIds: ['snowstorm-field'] },
  { id: 'ss_widen' as EvolutionNodeId, skillId: 'snowstorm' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ss_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'ss_chain' as EvolutionNodeId, skillId: 'snowstorm' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['ss_freeze' as EvolutionNodeId], exclusiveGroup: 'ss_tier2', modifierIds: ['cast-on-hit'] },
];

const snowstormMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'snowstorm' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 900, maxEchoes: 1 }] as BuildModifier[] },
];

const spiritWalkNodes: EvolutionNode[] = [
  { id: 'sw_untargetable' as EvolutionNodeId, skillId: 'spirit-walk' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'sw_tier1', modifierIds: ['untargetable'] },
  { id: 'sw_speed' as EvolutionNodeId, skillId: 'spirit-walk' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'sw_tier1', modifierIds: ['move-speed-bonus'] },
  { id: 'sw_echo' as EvolutionNodeId, skillId: 'spirit-walk' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['sw_untargetable' as EvolutionNodeId], exclusiveGroup: 'sw_tier2', modifierIds: ['echo-cast'] },
];

const spiritWalkMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'move-speed-bonus', value: 0.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'spirit-walk' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 600, maxEchoes: 1 }] as BuildModifier[] },
];

const curseOfOneNodes: EvolutionNode[] = [
  { id: 'co_death' as EvolutionNodeId, skillId: 'curse-of-one' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'co_tier1', modifierIds: ['cursed-death-touch'] },
  { id: 'co_range' as EvolutionNodeId, skillId: 'curse-of-one' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'co_tier1', modifierIds: ['movement-recoil'] },
  { id: 'co_spirit' as EvolutionNodeId, skillId: 'curse-of-one' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['co_death' as EvolutionNodeId], exclusiveGroup: 'co_tier2', modifierIds: ['spirit-walk'] },
];

const curseOfOneMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'curse-of-one' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 700, maxEchoes: 1 }] as BuildModifier[] },
];

const arcaneVolleyNodes: EvolutionNode[] = [
  { id: 'av_spread' as EvolutionNodeId, skillId: 'arcane-volley' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'av_tier1', modifierIds: ['projectile-count'] },
  { id: 'av_homing' as EvolutionNodeId, skillId: 'arcane-volley' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'av_tier1', modifierIds: ['homing'] },
  { id: 'av_echo' as EvolutionNodeId, skillId: 'arcane-volley' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['av_spread' as EvolutionNodeId], exclusiveGroup: 'av_tier2', modifierIds: ['echo-cast'] },
];

const arcaneVolleyMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'projectile-speed-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 200 }] as BuildModifier[] },
];

const voidRiftNodes: EvolutionNode[] = [
  { id: 'vr_pull' as EvolutionNodeId, skillId: 'void-rift' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'vr_tier1', modifierIds: ['root-field'] },
  { id: 'vr_drain' as EvolutionNodeId, skillId: 'void-rift' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'vr_tier1', modifierIds: ['life-steal-bonus'] },
  { id: 'vr_persistent' as EvolutionNodeId, skillId: 'void-rift' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['vr_pull' as EvolutionNodeId], exclusiveGroup: 'vr_tier2', modifierIds: ['persistent-casting'] },
];

const voidRiftMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'void-rift' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 1000, maxEchoes: 2 }] as BuildModifier[] },
];

const bloodPactNodes: EvolutionNode[] = [
  { id: 'bp_rage' as EvolutionNodeId, skillId: 'blood-pact' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'bp_tier1', modifierIds: ['damage-multiplier'] },
  { id: 'bp_speed' as EvolutionNodeId, skillId: 'blood-pact' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'bp_tier1', modifierIds: ['move-speed-bonus'] },
  { id: 'bp_persistent' as EvolutionNodeId, skillId: 'blood-pact' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['bp_rage' as EvolutionNodeId], exclusiveGroup: 'bp_tier2', modifierIds: ['persistent-casting'] },
];

const bloodPactMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'life-steal-bonus', value: 0.1 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-kill', skillId: 'blood-pact' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'untargetable', durationMs: 2000 }] as BuildModifier[] },
];

const lightBurstNodes: EvolutionNode[] = [
  { id: 'lb_purify' as EvolutionNodeId, skillId: 'light-burst' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'lb_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'lb_widen' as EvolutionNodeId, skillId: 'light-burst' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'lb_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'lb_persistent' as EvolutionNodeId, skillId: 'light-burst' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['lb_purify' as EvolutionNodeId], exclusiveGroup: 'lb_tier2', modifierIds: ['persistent-casting'] },
];

const lightBurstMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'light-burst' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 700, maxEchoes: 1 }] as BuildModifier[] },
];

const earthShatterNodes: EvolutionNode[] = [
  { id: 'es_widen' as EvolutionNodeId, skillId: 'earth-shatter' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'es_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'es_chain' as EvolutionNodeId, skillId: 'earth-shatter' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'es_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'es_persistent' as EvolutionNodeId, skillId: 'earth-shatter' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['es_widen' as EvolutionNodeId], exclusiveGroup: 'es_tier2', modifierIds: ['persistent-casting'] },
];

const earthShatterMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'earth-shatter' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 900, maxEchoes: 1 }] as BuildModifier[] },
];

const necroticTouchNodes: EvolutionNode[] = [
  { id: 'nt_drain' as EvolutionNodeId, skillId: 'necrotic-touch' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'nt_tier1', modifierIds: ['life-steal-bonus'] },
  { id: 'nt_spread' as EvolutionNodeId, skillId: 'necrotic-touch' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'nt_tier1', modifierIds: ['projectile-count'] },
  { id: 'nt_echo' as EvolutionNodeId, skillId: 'necrotic-touch' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['nt_drain' as EvolutionNodeId], exclusiveGroup: 'nt_tier2', modifierIds: ['echo-cast'] },
];

const necroticTouchMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'life-steal-bonus', value: 0.15 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-kill', skillId: 'necrotic-touch' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'untargetable', durationMs: 1500 }] as BuildModifier[] },
];

const celestialArrowNodes: EvolutionNode[] = [
  { id: 'ca_pierce' as EvolutionNodeId, skillId: 'celestial-arrow' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ca_tier1', modifierIds: ['projectile-piercing'] },
  { id: 'ca_homing' as EvolutionNodeId, skillId: 'celestial-arrow' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'ca_tier1', modifierIds: ['homing'] },
  { id: 'ca_rapid' as EvolutionNodeId, skillId: 'celestial-arrow' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['ca_pierce' as EvolutionNodeId], exclusiveGroup: 'ca_tier2', modifierIds: ['cast-time-multiplier'] },
];

const celestialArrowMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'projectile-speed-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 150 }] as BuildModifier[] },
];

const voidStepNodes: EvolutionNode[] = [
  { id: 'vs_blink' as EvolutionNodeId, skillId: 'void-step' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'vs_tier1', modifierIds: ['untargetable'] },
  { id: 'vs_speed' as EvolutionNodeId, skillId: 'void-step' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'vs_tier1', modifierIds: ['move-speed-bonus'] },
  { id: 'vs_echo' as EvolutionNodeId, skillId: 'void-step' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['vs_blink' as EvolutionNodeId], exclusiveGroup: 'vs_tier2', modifierIds: ['echo-cast'] },
];

const voidStepMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'move-speed-bonus', value: 0.2 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'void-step' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'untargetable', durationMs: 3000 }] as BuildModifier[] },
];

export const EVOLUTION_GRAPHS: readonly EvolutionGraph[] = [
  { skillId: 'fireball' as SkillId, nodes: fireballNodes, milestones: fireballMilestones },
  { skillId: 'frost-nova' as SkillId, nodes: frostNovaNodes, milestones: frostNovaMilestones },
  { skillId: 'storm' as SkillId, nodes: stormNodes, milestones: stormMilestones },
  { skillId: 'shadow-clone' as SkillId, nodes: shadowCloneNodes, milestones: shadowCloneMilestones },
  { skillId: 'poison-seed' as SkillId, nodes: poisonSeedNodes, milestones: poisonSeedMilestones },
  { skillId: 'laser-bolt' as SkillId, nodes: laserBoltNodes, milestones: laserBoltMilestones },
  { skillId: 'root-grasp' as SkillId, nodes: rootGraspNodes, milestones: rootGraspMilestones },
  { skillId: 'snowstorm' as SkillId, nodes: snowstormNodes, milestones: snowstormMilestones },
  { skillId: 'spirit-walk' as SkillId, nodes: spiritWalkNodes, milestones: spiritWalkMilestones },
  { skillId: 'curse-of-one' as SkillId, nodes: curseOfOneNodes, milestones: curseOfOneMilestones },
  { skillId: 'arcane-volley' as SkillId, nodes: arcaneVolleyNodes, milestones: arcaneVolleyMilestones },
  { skillId: 'void-rift' as SkillId, nodes: voidRiftNodes, milestones: voidRiftMilestones },
  { skillId: 'blood-pact' as SkillId, nodes: bloodPactNodes, milestones: bloodPactMilestones },
  { skillId: 'light-burst' as SkillId, nodes: lightBurstNodes, milestones: lightBurstMilestones },
  { skillId: 'earth-shatter' as SkillId, nodes: earthShatterNodes, milestones: earthShatterMilestones },
  { skillId: 'necrotic-touch' as SkillId, nodes: necroticTouchNodes, milestones: necroticTouchMilestones },
  { skillId: 'celestial-arrow' as SkillId, nodes: celestialArrowNodes, milestones: celestialArrowMilestones },
  { skillId: 'void-step' as SkillId, nodes: voidStepNodes, milestones: voidStepMilestones },
];

export function resolveEvolutionGraph(skillId: SkillId): EvolutionGraph | null {
  for (const g of EVOLUTION_GRAPHS) {
    if (g.skillId === skillId) return g;
  }
  return null;
}

/**
 * ── Tome tags ──
 *
 * Maps skill tome item ids to the skill tag they unlock. A skill with
 * `requiredTomeTag: 'tome_fireball'` can only be cast while the player has an
 * item in their equipment that maps to that tag. Skills without
 * `requiredTomeTag` work for any player.
 *
 * No hard class locks: a Vanguard can read the fireball tome and cast it, an
 * Arcanist can pick up a ranger tome. The tome gates the *skill*, not the
 * player. Later, tomes can be found as loot, bought from vendors, or given as
 * quest rewards — each skill's book is a separate findable item.
 */

export type TomeTag = string;

export const TOME_TAGS: Readonly<Record<string, TomeTag>> = {
  'tome_fireball': 'tome_fireball',
  'tome_storm': 'tome_storm',
  'tome_shadow_clone': 'tome_shadow_clone',
  'tome_poison_seed': 'tome_poison_seed',
  'tome_laser_bolt': 'tome_laser_bolt',
  'tome_root_grasp': 'tome_root_grasp',
  'tome_snowstorm': 'tome_snowstorm',
  'tome_spirit_walk': 'tome_spirit_walk',
  'tome_curse_of_one': 'tome_curse_of_one',
  'tome_frost_nova': 'tome_frost_nova',
  'tome_arcane_volley': 'tome_arcane_volley',
  'tome_void_rift': 'tome_void_rift',
  'tome_blood_pact': 'tome_blood_pact',
  'tome_light_burst': 'tome_light_burst',
  'tome_earth_shatter': 'tome_earth_shatter',
  'tome_necrotic_touch': 'tome_necrotic_touch',
  'tome_celestial_arrow': 'tome_celestial_arrow',
  'tome_void_step': 'tome_void_step',
};

/**
 * Tome tag → Skill id. Lets the client resolve which skill a tome unlocks.
 */
export const TOME_TAG_TO_SKILL_ID: Readonly<Record<TomeTag, SkillId>> = {
  'tome_fireball': 'fireball' as SkillId,
  'tome_storm': 'storm' as SkillId,
  'tome_shadow_clone': 'shadow-clone' as SkillId,
  'tome_poison_seed': 'poison-seed' as SkillId,
  'tome_laser_bolt': 'laser-bolt' as SkillId,
  'tome_root_grasp': 'root-grasp' as SkillId,
  'tome_snowstorm': 'snowstorm' as SkillId,
  'tome_spirit_walk': 'spirit-walk' as SkillId,
  'tome_curse_of_one': 'curse-of-one' as SkillId,
  'tome_frost_nova': 'frost-nova' as SkillId,
  'tome_arcane_volley': 'arcane-volley' as SkillId,
  'tome_void_rift': 'void-rift' as SkillId,
  'tome_blood_pact': 'blood-pact' as SkillId,
  'tome_light_burst': 'light-burst' as SkillId,
  'tome_earth_shatter': 'earth-shatter' as SkillId,
  'tome_necrotic_touch': 'necrotic-touch' as SkillId,
  'tome_celestial_arrow': 'celestial-arrow' as SkillId,
  'tome_void_step': 'void-step' as SkillId,
};

export function tomeTagForItem(itemId: string): TomeTag | null {
  return TOME_TAGS[itemId] ?? null;
}

/**
 * Checks whether a player's equipment contains at least one tome item matching
 * the required tag. `undefined`/`null` tag means "any player ok".
 */
export function hasTomeForTag(equipment: readonly string[] | undefined, requiredTag: TomeTag | undefined): boolean {
  if (!requiredTag) return true;
  if (!equipment) return false;
  for (const itemId of equipment) {
    if (tomeTagForItem(itemId) === requiredTag) return true;
  }
  return false;
}

/**
 * ── Movement techniques ──
 *
 * Authoritative catalogue of movement techniques. Client reads this from the
 * server (/movement/techniques) to render them in the menu; the server uses
 * the same list to know which techniques exist.
 */

export const MOVEMENT_TECHNIQUES: readonly MovementTechnique[] = [
  {
    id: 'double-jump',
    name: 'Double Jump',
    maxJumps: 2,
    airDashForce: 12,
    airPushForce: 8,
    airwalkEnabled: true,
  },
  {
    id: 'air-push',
    name: 'Air Push',
    airDashForce: 12,
    airPushForce: 8,
  },
  {
    id: 'air-reset',
    name: 'Air Reset',
    maxJumps: 2,
    airDashForce: 12,
    airPushForce: 8,
  },
  {
    id: 'spirit-walk',
    name: 'Spirit Walk',
    airDashForce: 12,
    airPushForce: 8,
  },
];

export function getMovementTechniques(): readonly MovementTechnique[] {
  return MOVEMENT_TECHNIQUES;
}

export function getMovementTechnique(id: string): MovementTechnique | null {
  for (const t of MOVEMENT_TECHNIQUES) {
    if (t.id === id) return t;
  }
  return null;
}

/**
 * ── Tome Affixes ──
 *
 * Randomized modifiers that can roll on skill tomes. Each affix changes the
 * behavior of the skill cast from that tome (e.g. faster cast time, more
 * damage, reduced cooldown, unique color tint). Tomes with affixes are the
 * endgame trade commodity — a level-140 tome with "+15% fast cast" and a
 * unique color is worth more than a plain one.
 *
 * A tome's affixes stack with the skill's own evolution modifiers on the
 * client resolver (resolveBuild). The server trusts affix values only from
 * tome instances it has generated or validated through trades.
 */

export type TomeAffixId = string & { readonly __tomeAffixBrand: unique symbol };

export interface TomeAffix {
  readonly id: TomeAffixId;
  readonly name: string;
  readonly description: string;
  /** Color tint applied to the tome's VFX when equipped (hex). */
  readonly colorTint?: string;
  /** Modifier applied to the resolved skill build. */
  readonly modifier: BuildModifier;
  /** Rarity weight — higher = more common. */
  readonly weight: number;
  /** Minimum character level required to use a tome with this affix. */
  readonly minCharacterLevel?: number;
}

/**
 * All possible tome affixes. Production can load these from data files;
 * kept here as a single source of truth so client and server agree.
 */
export const TOME_AFFIXES: readonly TomeAffix[] = [
  {
    id: 'fast-cast' as TomeAffixId,
    name: 'Schnellcast',
    description: '-15% Cast Time',
    colorTint: '#ffd700',
    modifier: { type: 'cast-time-multiplier', value: 0.85 },
    weight: 30,
  },
  {
    id: 'overcharge' as TomeAffixId,
    name: 'Überladung',
    description: '+20% Schaden, +20% Mana-Kosten',
    colorTint: '#ff4444',
    modifier: { type: 'damage-multiplier', value: 1.2 },
    weight: 25,
  },
  {
    id: 'cooldown-reduction' as TomeAffixId,
    name: 'Schnelle Wiederaufladung',
    description: '-20% Cooldown',
    colorTint: '#44ff44',
    modifier: { type: 'cooldown-multiplier', value: 0.8 },
    weight: 25,
  },
  {
    id: 'area-expansion' as TomeAffixId,
    name: 'Flächenausdehnung',
    description: '+25% AoE-Radius',
    colorTint: '#4444ff',
    modifier: { type: 'area-radius-multiplier', value: 1.25 },
    weight: 20,
  },
  {
    id: 'multicast-affix' as TomeAffixId,
    name: 'Mehrfachschuss',
    description: '+1 Projektil',
    colorTint: '#ff44ff',
    modifier: { type: 'projectile-count', amount: 1 },
    weight: 15,
  },
  {
    id: 'homing-affix' as TomeAffixId,
    name: 'Anvisierung',
    description: 'Projektile verfolgen Ziele',
    colorTint: '#ffff44',
    modifier: { type: 'projectile-homing', strength: 1 },
    weight: 15,
  },
  {
    id: 'mana-efficiency' as TomeAffixId,
    name: 'Manaeffizienz',
    description: '-15% Mana-Kosten',
    colorTint: '#44ffff',
    modifier: { type: 'mana-cost-multiplier', value: 0.85 },
    weight: 20,
  },
  {
    id: 'cursed-tome' as TomeAffixId,
    name: 'Verflucht',
    description: '-1 Max HP, +50% Schaden',
    colorTint: '#880000',
    modifier: { type: 'damage-multiplier', value: 1.5 },
    weight: 5,
    minCharacterLevel: 60,
  },
];

export function getTomeAffix(id: TomeAffixId): TomeAffix | null {
  for (const affix of TOME_AFFIXES) {
    if (affix.id === id) return affix;
  }
  return null;
}

/**
 * Roll affixes for a generated tome. Number of affixes depends on rarity
 * tier; higher-tier tomes get more affixes. Pure function, seedable.
 */
export function rollTomeAffixes(
  tier: 'common' | 'rare' | 'epic' | 'legendary',
  rng: () => number,
): readonly TomeAffix[] {
  const maxAffixes = { common: 1, rare: 2, epic: 3, legendary: 4 }[tier];
  const weighted = TOME_AFFIXES.filter((a) => a.weight > 0);
  const totalWeight = weighted.reduce((sum, a) => sum + a.weight, 0);
  const chosen: TomeAffix[] = [];
  const used = new Set<TomeAffixId>();

  while (chosen.length < maxAffixes && used.size < weighted.length) {
    const roll = rng() * totalWeight;
    let acc = 0;
    let picked: TomeAffix | null = null;
    for (const affix of weighted) {
      acc += affix.weight;
      if (roll <= acc && !used.has(affix.id)) {
        picked = affix;
        break;
      }
    }
    if (!picked) break;
    used.add(picked.id);
    chosen.push(picked);
  }

  return chosen;
}

/**
 * ── Tome Instance ──
 *
 * Per-instance tome data. A tome stack in the inventory is one instance with
 * its own affixes, enhancement level, color roll and previous owner. This is
 * what gets traded between players.
 */

export interface TomeInstance {
  /** Stable instance id, persists across trades and server restarts. */
  readonly instanceId: string;
  /** Base tome item id (e.g. 'tome_fireball'). */
  readonly itemId: string;
  /** The skill tag this tome unlocks. */
  readonly tomeTag: TomeTag;
  /** Affixes rolled on this tome. */
  readonly affixes: readonly TomeAffix[];
  /** Enhancement level from soulstone upgrades (0 = base). */
  readonly enhancementLevel: number;
  /** Max enhancement (hard cap). */
  readonly maxEnhancement: number;
  /** Color tint hex for VFX, derived from affixes or random roll. */
  readonly colorTint: string;
  /** Minimum character level to equip/use this tome. */
  readonly minCharacterLevel: number;
  /** Previous owner's name (shown in tooltip). Undefined if self-found. */
  readonly previousOwner?: string;
  /** When the tome was created / looted (epoch ms). */
  readonly acquiredAt: number;
}

/**
 * Creates a new tome instance with rolled affixes and derived properties.
 */
export function createTomeInstance(
  itemId: string,
  tier: 'common' | 'rare' | 'epic' | 'legendary',
  rng: () => number,
  previousOwner?: string,
): TomeInstance {
  const tag = TOME_TAGS[itemId];
  if (!tag) throw new Error(`Unknown tome item ${itemId}`);
  const affixes = rollTomeAffixes(tier, rng);
  const colorTint = affixes.length > 0 ? affixes[affixes.length - 1].colorTint ?? '#ffffff' : '#ffffff';
  const maxEnhancement = { common: 3, rare: 5, epic: 7, legendary: 10 }[tier];
  const minCharacterLevel = Math.max(
    ...affixes.map((a) => a.minCharacterLevel ?? 1),
    tier === 'legendary' ? 100 : tier === 'epic' ? 70 : tier === 'rare' ? 40 : 1,
  );

  return {
    instanceId: `tome_${Date.now()}_${Math.floor(rng() * 1000000)}`,
    itemId,
    tomeTag: tag,
    affixes,
    enhancementLevel: 0,
    maxEnhancement,
    colorTint,
    minCharacterLevel,
    previousOwner,
    acquiredAt: Date.now(),
  };
}

/**
 * Computes the total build modifier from a tome's affixes + enhancement.
 * Enhancement adds a flat damage multiplier per level (+5% per +1).
 * Enhancement level comes from item metadata (`metadata.enhancementLevel`),
 * managed by the existing server-side enhancement system
 * (`FrontierSmithRoll.ts`, `PlusTierSteps.ts`).
 */
export function computeTomeBuildModifiers(
  affixes: readonly TomeAffix[],
  enhancementLevel: number,
): BuildModifier[] {
  const mods: BuildModifier[] = [...affixes.map((a) => a.modifier)];
  if (enhancementLevel > 0) {
    mods.push({ type: 'damage-multiplier', value: 1 + 0.05 * enhancementLevel });
  }
  return mods;
}

/**
 * The shared soulstone material item id. Tomes reuse the existing enhancement
 * system (material_soulstone, 0→+12). Not a separate tome-specific currency.
 */
export const SOULSTONE_ITEM_ID = 'material_soulstone';

/**
 * Checks whether an item id is the shared soulstone material.
 */
export function isSoulstoneItem(itemId: string): boolean {
  return itemId === SOULSTONE_ITEM_ID;
}
