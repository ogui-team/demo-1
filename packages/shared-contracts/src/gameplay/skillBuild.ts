/**
 * Skill Build — shared contracts for the data-driven skill evolution layer.
 *
 * This sits NEXT TO the existing systems:
 * - `progression.ts` owns the VIT/AGI/TEC/FOC attribute tree (passive stats).
 * - `tropical-horror-skills.ts` owns the seven authored tropical horror skills.
 * - `AbilitySystem` owns cast execution, cooldowns, projectiles, AoE.
 * - `tome-marathon` owns the marathon 300-skill expansion (data-driven).
 *
 * This file owns the CONTRACTS only: skill ids, the evolution graph shape,
 * the resolved build DTO, and the cast intent. No behaviour lives here.
 */

/* tls:disable-next-line - circular import safe — tome-marathon imports types-only from skillBuild */
import { MARATHON_SKILL_DEFINITIONS, MARATHON_TOME_TAGS, MARATHON_TOME_TAG_TO_SKILL_ID, MARATHON_EVOLUTION_GRAPHS, MARATHON_ARCHETYPES } from './tome-marathon';
import type { MarathonMechanic } from './tome-marathon';

export type SkillId = string & { readonly __skillBrand: unique symbol };
export type EvolutionNodeId = string & { readonly __evolutionNodeBrand: unique symbol };

export type SkillMechanicTag = MarathonMechanic;

/** Every recognised mechanic tag. Interpretation lives in 2-systems; this is pure data. */
export const SKILL_MECHANIC_TAGS: readonly SkillMechanicTag[] = [
  'foundation',
  'linked-nodes',
  'moving-spawn',
  'two-stage',
  'terrain-shift',
  'mega-construct',
  'chain-trigger',
];

/** Extracts a skill's mechanic tag from its definition tags. Returns null when none. */
export function mechanicForDefinition(def: SkillDefinitionEntry): SkillMechanicTag | null {
  for (const tag of def.tags) {
    if (SKILL_MECHANIC_TAGS.includes(tag as SkillMechanicTag)) {
      return tag as SkillMechanicTag;
    }
  }
  return null;
}

/** Extracts an archetype tag from a skill's definition tags. Returns null when none. */
export function archetypeForDefinition(def: SkillDefinitionEntry): string | null {
  for (const tag of def.tags) {
    if (MARATHON_ARCHETYPE_SET.has(tag)) return tag;
  }
  return null;
}

const MARATHON_ARCHETYPE_SET = new Set<string>(MARATHON_ARCHETYPES);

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

  /**
   * Mechanic tag carried by the skill's definition tags
   * (e.g. 'linked-nodes', 'terrain-shift'). Null/undefined when the skill
   * has no mechanic tag. Purely data — interpretation lives in 2-systems.
   */
  readonly mechanic?: SkillMechanicTag | null;

  /**
   * Archetype tag carried by the skill's definition tags
   * (e.g. 'portal', 'sentry'). Null/undefined when the skill is not an
   * archetype skill.
   */
  readonly archetype?: string | null;

  /** Movement behaviour modifiers (e.g. move-speed-bonus, spirit-walk). */
  readonly behaviorMovement?: readonly BuildModifier[];

  /** Trigger behaviour modifiers (cast-on-hit, echo-cast, shadow-clone, …). */
  readonly behaviorTrigger?: readonly BuildModifier[];

  /** Field behaviour modifiers (root-field, storm-field, poison-seed, …). */
  readonly behaviorField?: readonly BuildModifier[];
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
    id: 'titan-smash' as SkillId,
    tags: ['titan', 'melee', 'area'],
    base: { castTimeMs: 1200, manaCost: 50, cooldownMs: 10000, damage: 120, range: 8 },
    delivery: { type: 'area', areaRadius: 6, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'colossus-stomp' as SkillId,
    tags: ['titan', 'control', 'area'],
    base: { castTimeMs: 1500, manaCost: 60, cooldownMs: 15000, damage: 40, range: 12 },
    delivery: { type: 'area', areaRadius: 10, durationMs: 4000 },
    maxLevel: 140,
  },
  {
    id: 'blood-mage' as SkillId,
    tags: ['blood', 'sacrifice', 'area'],
    requiredTomeTag: 'tome_blood_mage',
    base: { castTimeMs: 1000, manaCost: 0, cooldownMs: 8000, damage: 0, range: 25 },
    delivery: { type: 'area', areaRadius: 10, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'arcane-archer' as SkillId,
    tags: ['arcane', 'ranged', 'projectile'],
    requiredTomeTag: 'tome_arcane_archer',
    base: { castTimeMs: 800, manaCost: 20, cooldownMs: 1000, damage: 35, range: 80 },
    delivery: { type: 'projectile', projectileSpeed: 28, projectileRadius: 0.4, projectileCount: 1 },
    maxLevel: 140,
  },
  {
    id: 'necromancer' as SkillId,
    tags: ['death', 'summon', 'drain'],
    requiredTomeTag: 'tome_necromancer',
    base: { castTimeMs: 1500, manaCost: 50, cooldownMs: 25000, damage: 0, range: 20 },
    delivery: { type: 'summon', durationMs: 60000 },
    maxLevel: 140,
  },
  {
    id: 'paladin' as SkillId,
    tags: ['holy', 'healing', 'protection'],
    requiredTomeTag: 'tome_paladin',
    base: { castTimeMs: 1200, manaCost: 40, cooldownMs: 15000, damage: 15, range: 15 },
    delivery: { type: 'area', areaRadius: 8, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'berserker' as SkillId,
    tags: ['rage', 'melee', 'berserk'],
    requiredTomeTag: 'tome_berserker',
    base: { castTimeMs: 500, manaCost: 30, cooldownMs: 20000, damage: 40, range: 3 },
    delivery: { type: 'area', areaRadius: 5, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'druid' as SkillId,
    tags: ['nature', 'shape-shift', 'healing'],
    requiredTomeTag: 'tome_druid',
    base: { castTimeMs: 1500, manaCost: 45, cooldownMs: 30000, damage: 20, range: 30 },
    delivery: { type: 'area', areaRadius: 12, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'illusionist' as SkillId,
    tags: ['illusion', 'deception', 'stealth'],
    requiredTomeTag: 'tome_illusionist',
    base: { castTimeMs: 800, manaCost: 35, cooldownMs: 20000, damage: 0, range: 0 },
    delivery: { type: 'self', durationMs: 15000 },
    maxLevel: 140,
  },
  {
    id: 'technomancer' as SkillId,
    tags: ['tech', 'magic', 'projectile'],
    requiredTomeTag: 'tome_technomancer',
    base: { castTimeMs: 1000, manaCost: 45, cooldownMs: 12000, damage: 55, range: 55 },
    delivery: { type: 'projectile', projectileSpeed: 32, projectileRadius: 0.5, projectileCount: 2 },
    maxLevel: 140,
  },
  {
    id: 'shield-bash' as SkillId,
    tags: ['vanguard', 'melee', 'control'],
    base: { castTimeMs: 600, manaCost: 25, cooldownMs: 4000, damage: 35, range: 4 },
    delivery: { type: 'area', areaRadius: 3, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'volley-shot' as SkillId,
    tags: ['ranger', 'projectile', 'area'],
    base: { castTimeMs: 900, manaCost: 30, cooldownMs: 6000, damage: 25, range: 45 },
    delivery: { type: 'projectile', projectileSpeed: 26, projectileRadius: 0.5, projectileCount: 5 },
    maxLevel: 140,
  },
  {
    id: 'arcane-barrage' as SkillId,
    tags: ['arcanist', 'fire', 'area'],
    base: { castTimeMs: 1100, manaCost: 45, cooldownMs: 8000, damage: 55, range: 35 },
    delivery: { type: 'area', areaRadius: 7, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'ice-lance' as SkillId,
    tags: ['ice', 'projectile'],
    requiredTomeTag: 'tome_ice_lance',
    base: { castTimeMs: 800, manaCost: 30, cooldownMs: 6000, damage: 45, range: 35 },
    delivery: { type: 'projectile', projectileSpeed: 20, projectileRadius: 0.5, projectileCount: 1 },
    maxLevel: 140,
  },
  {
    id: 'holy' as SkillId,
    tags: ['holy', 'healing'],
    requiredTomeTag: 'tome_holy',
    base: { castTimeMs: 1200, manaCost: 40, cooldownMs: 8000, damage: 15, range: 25 },
    delivery: { type: 'area', areaRadius: 8, durationMs: 0 },
    maxLevel: 140,
  },
  {
    id: 'earth-shatter' as SkillId,
    tags: ['earth', 'area'],
    requiredTomeTag: 'tome_earth_shatter',
    base: { castTimeMs: 1000, manaCost: 40, cooldownMs: 8000, damage: 30, range: 40 },
    delivery: { type: 'area', areaRadius: 10, durationMs: 5000 },
    maxLevel: 140,
  },
  {
    id: 'nature-bloom' as SkillId,
    tags: ['nature', 'area', 'healing'],
    requiredTomeTag: 'tome_nature_bloom',
    base: { castTimeMs: 800, manaCost: 35, cooldownMs: 7000, damage: 25, range: 35 },
    delivery: { type: 'area', areaRadius: 5, durationMs: 3000 },
    maxLevel: 140,
  },
  {
    id: 'void-rift' as SkillId,
    tags: ['void', 'summon'],
    requiredTomeTag: 'tome_void_rift',
    base: { castTimeMs: 1200, manaCost: 50, cooldownMs: 15000, damage: 0, range: 25 },
    delivery: { type: 'summon', durationMs: 60000 },
    maxLevel: 140,
  },
  {
    id: 'arcane-volley' as SkillId,
    tags: ['arcane', 'projectile', 'area'],
    requiredTomeTag: 'tome_arcane_volley',
    base: { castTimeMs: 900, manaCost: 35, cooldownMs: 7000, damage: 40, range: 45 },
    delivery: { type: 'projectile', projectileSpeed: 25, projectileRadius: 0.4, projectileCount: 5 },
    maxLevel: 140,
  },
  ...MARATHON_SKILL_DEFINITIONS,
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

// ── Blood-mage evolution ─────────────────────────────────────────────────
const bloodMageNodes: EvolutionNode[] = [
  { id: 'bm_vampiric' as EvolutionNodeId, skillId: 'blood-mage' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'bm_tier1', modifierIds: ['vampiric-touch'] },
  { id: 'bm_blood-boil' as EvolutionNodeId, skillId: 'blood-mage' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'bm_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'bm_ritual' as EvolutionNodeId, skillId: 'blood-mage' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['bm_vampiric' as EvolutionNodeId], exclusiveGroup: 'bm_tier2', modifierIds: ['persistent-casting'] },
  { id: 'bm_sacrifice' as EvolutionNodeId, skillId: 'blood-mage' as SkillId, requiredSkillLevel: 90, requiredMastery: 75, prerequisites: ['bm_blood-boil' as EvolutionNodeId], exclusiveGroup: 'bm_tier3', modifierIds: ['soul-seeker'] },
];

const bloodMageMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.25, skillId: 'blood-mage' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 600, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Arcane Archer evolution ──────────────────────────────────────────────
const arcaneArcherNodes: EvolutionNode[] = [
  { id: 'aa_pierce' as EvolutionNodeId, skillId: 'arcane-archer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'aa_tier1', modifierIds: ['projectile-piercing'] },
  { id: 'aa_homing' as EvolutionNodeId, skillId: 'arcane-archer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'aa_tier1', modifierIds: ['homing'] },
  { id: 'aa_rapid' as EvolutionNodeId, skillId: 'arcane-archer' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['aa_pierce' as EvolutionNodeId], exclusiveGroup: 'aa_tier2', modifierIds: ['multicast'] },
];

const arcaneArcherMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-kill', skillId: 'arcane-archer' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 300 }] as BuildModifier[] },
];

// ── Necromancer evolution ────────────────────────────────────────────────
const necromancerNodes: EvolutionNode[] = [
  { id: 'nm_army' as EvolutionNodeId, skillId: 'necromancer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'nm_tier1', modifierIds: ['shadow-clone'] },
  { id: 'nm_drain' as EvolutionNodeId, skillId: 'necromancer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'nm_tier1', modifierIds: ['vampiric-touch'] },
  { id: 'nm_autonomous' as EvolutionNodeId, skillId: 'necromancer' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['nm_army' as EvolutionNodeId], exclusiveGroup: 'nm_tier2', modifierIds: ['autonomous-casting'] },
];

const necromancerMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.6 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'necromancer' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 800, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Paladin evolution ────────────────────────────────────────────────────
const paladinNodes: EvolutionNode[] = [
  { id: 'pd_shield' as EvolutionNodeId, skillId: 'paladin' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'pd_tier1', modifierIds: ['untargetable'] },
  { id: 'pd_heal' as EvolutionNodeId, skillId: 'paladin' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'pd_tier1', modifierIds: ['move-speed-bonus'] },
  { id: 'pd_aura' as EvolutionNodeId, skillId: 'paladin' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['pd_shield' as EvolutionNodeId], exclusiveGroup: 'pd_tier2', modifierIds: ['persistent-casting'] },
];

const paladinMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'paladin' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 700, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Berserker evolution ──────────────────────────────────────────────────
const berserkerNodes: EvolutionNode[] = [
  { id: 'br_rage' as EvolutionNodeId, skillId: 'berserker' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'br_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'br_cleave' as EvolutionNodeId, skillId: 'berserker' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'br_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'br_unrelenting' as EvolutionNodeId, skillId: 'berserker' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['br_rage' as EvolutionNodeId], exclusiveGroup: 'br_tier2', modifierIds: ['persistent-casting'] },
];

const berserkerMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cast-time-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.4 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.25, skillId: 'berserker' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 500, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Druid evolution ──────────────────────────────────────────────────────
const druidNodes: EvolutionNode[] = [
  { id: 'dr_widen' as EvolutionNodeId, skillId: 'druid' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'dr_tier1', modifierIds: ['area-radius-multiplier'] },
  { id: 'dr_chain' as EvolutionNodeId, skillId: 'druid' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'dr_tier1', modifierIds: ['cast-on-hit'] },
  { id: 'dr_persistent' as EvolutionNodeId, skillId: 'druid' as SkillId, requiredSkillLevel: 50, requiredMastery: 25, prerequisites: ['dr_widen' as EvolutionNodeId], exclusiveGroup: 'dr_tier2', modifierIds: ['persistent-casting'] },
];

const druidMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'area-radius-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'druid' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 900, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Illusionist evolution ────────────────────────────────────────────────
const illusionistNodes: EvolutionNode[] = [
  { id: 'il_untargetable' as EvolutionNodeId, skillId: 'illusionist' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'il_tier1', modifierIds: ['untargetable'] },
  { id: 'il_speed' as EvolutionNodeId, skillId: 'illusionist' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'il_tier1', modifierIds: ['move-speed-bonus'] },
  { id: 'il_echo' as EvolutionNodeId, skillId: 'illusionist' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['il_untargetable' as EvolutionNodeId], exclusiveGroup: 'il_tier2', modifierIds: ['echo-cast'] },
];

const illusionistMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'move-speed-bonus', value: 0.35 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'duration-multiplier', value: 1.5 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-hit', chance: 0.2, skillId: 'illusionist' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 600, maxEchoes: 1 }] as BuildModifier[] },
];

// ── Technomancer evolution ───────────────────────────────────────────────
const technomancerNodes: EvolutionNode[] = [
  { id: 'tm_pierce' as EvolutionNodeId, skillId: 'technomancer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'tm_tier1', modifierIds: ['projectile-piercing'] },
  { id: 'tm_homing' as EvolutionNodeId, skillId: 'technomancer' as SkillId, requiredSkillLevel: 20, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'tm_tier1', modifierIds: ['homing'] },
  { id: 'tm_echo' as EvolutionNodeId, skillId: 'technomancer' as SkillId, requiredSkillLevel: 70, requiredMastery: 50, prerequisites: ['tm_pierce' as EvolutionNodeId], exclusiveGroup: 'tm_tier2', modifierIds: ['echo-cast'] },
];

const technomancerMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 40, modifiers: [{ type: 'damage-multiplier', value: 1.3 }] as BuildModifier[] },
  { level: 60, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 80, modifiers: [{ type: 'projectile-count', amount: 1 }] as BuildModifier[] },
  { level: 100, modifiers: [{ type: 'cast-on-kill', skillId: 'technomancer' as SkillId }] as BuildModifier[] },
  { level: 120, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 250 }] as BuildModifier[] },
];

// ── Found tome skill evolutions ───────────────────────────────────────────
const iceLanceNodes: EvolutionNode[] = [
  { id: 'il_pierce' as EvolutionNodeId, skillId: 'ice-lance' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'il_tier1', modifierIds: ['projectile-piercing'] },
];
const iceLanceMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 250 }] as BuildModifier[] },
];

const holyNodes: EvolutionNode[] = [
  { id: 'hol_heal' as EvolutionNodeId, skillId: 'holy' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'hol_tier1', modifierIds: ['area-radius-multiplier'] },
];
const holyMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 800, maxEchoes: 1 }] as BuildModifier[] },
];

const earthShatterNodes: EvolutionNode[] = [
  { id: 'es_shatter' as EvolutionNodeId, skillId: 'earth-shatter' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'es_tier1', modifierIds: ['area-radius-multiplier'] },
];
const earthShatterMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'cast-while-moving' }] as BuildModifier[] },
];

const natureBloomNodes: EvolutionNode[] = [
  { id: 'nb_bloom' as EvolutionNodeId, skillId: 'nature-bloom' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'nb_tier1', modifierIds: ['area-radius-multiplier'] },
];
const natureBloomMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'damage-multiplier', value: 1.2 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 900, maxEchoes: 1 }] as BuildModifier[] },
];

const voidRiftNodes: EvolutionNode[] = [
  { id: 'vr_void' as EvolutionNodeId, skillId: 'void-rift' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'vr_tier1', modifierIds: ['area-radius-multiplier'] },
];
const voidRiftMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cooldown-multiplier', value: 0.8 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'echo-cast', delayMs: 700, maxEchoes: 1 }] as BuildModifier[] },
];

const arcaneVolleyNodes: EvolutionNode[] = [
  { id: 'av_multi' as EvolutionNodeId, skillId: 'arcane-volley' as SkillId, requiredSkillLevel: 1, requiredMastery: 0, prerequisites: [], exclusiveGroup: 'av_tier1', modifierIds: ['projectile-count'] },
];
const arcaneVolleyMilestones: EvolutionMilestone[] = [
  { level: 20, modifiers: [{ type: 'cast-time-multiplier', value: 0.7 }] as BuildModifier[] },
  { level: 140, modifiers: [{ type: 'skill-replication', replicaCount: 2, spreadMs: 300 }] as BuildModifier[] },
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
  { skillId: 'blood-mage' as SkillId, nodes: bloodMageNodes, milestones: bloodMageMilestones },
  { skillId: 'arcane-archer' as SkillId, nodes: arcaneArcherNodes, milestones: arcaneArcherMilestones },
  { skillId: 'necromancer' as SkillId, nodes: necromancerNodes, milestones: necromancerMilestones },
  { skillId: 'paladin' as SkillId, nodes: paladinNodes, milestones: paladinMilestones },
  { skillId: 'berserker' as SkillId, nodes: berserkerNodes, milestones: berserkerMilestones },
  { skillId: 'druid' as SkillId, nodes: druidNodes, milestones: druidMilestones },
  { skillId: 'illusionist' as SkillId, nodes: illusionistNodes, milestones: illusionistMilestones },
  { skillId: 'technomancer' as SkillId, nodes: technomancerNodes, milestones: technomancerMilestones },
  // Found tome skills — minimal evolution graphs, one node + milestone each.
  { skillId: 'ice-lance' as SkillId, nodes: iceLanceNodes, milestones: iceLanceMilestones },
  { skillId: 'holy' as SkillId, nodes: holyNodes, milestones: holyMilestones },
  { skillId: 'earth-shatter' as SkillId, nodes: earthShatterNodes, milestones: earthShatterMilestones },
  { skillId: 'nature-bloom' as SkillId, nodes: natureBloomNodes, milestones: natureBloomMilestones },
  { skillId: 'void-rift' as SkillId, nodes: voidRiftNodes, milestones: voidRiftMilestones },
  { skillId: 'arcane-volley' as SkillId, nodes: arcaneVolleyNodes, milestones: arcaneVolleyMilestones },
  ...MARATHON_EVOLUTION_GRAPHS,
];

/**
 * ── Diablo II-style tier rows ──
 *
 * The skill tree renders nodes in six horizontal tier rows. Each row corresponds
 * to a skill level bracket; a node sits in the tier row whose bracket contains
 * its `requiredSkillLevel`. Tiers are spaced evenly so the tree reads as a
 * vertical progression ladder.
 *
 * Tier breakpoints (skill level): 1 | 6 | 12 | 18 | 24 | 30
 *   Tier 1: levels 1-5   Tier 2: levels 6-11   Tier 3: levels 12-17
 *   Tier 4: levels 18-23 Tier 5: levels 24-29   Tier 6: levels 30+
 *
 * Existing evolution nodes use levels 20/50/70/90/110/140, which all fall into
 * tier 6 under this scheme. New skills authored for the tiered layout use levels
 * 1-30 so they distribute across all six rows.
 */
export const TIER_LEVELS: readonly number[] = [1, 6, 12, 18, 24, 30];

/**
 * Map a skill level to its 0-based tier index. Level 1-5 -> 0, ..., level 30+ -> 5.
 */
export function tierForLevel(level: number): number {
  let tier = TIER_LEVELS.length - 1;
  for (let i = 0; i < TIER_LEVELS.length; i++) {
    if (level < TIER_LEVELS[i]!) {
      tier = i - 1;
      break;
    }
  }
  return Math.max(0, Math.min(tier, TIER_LEVELS.length - 1));
}

/**
 * Map an evolution node to its tier row based on `requiredSkillLevel`.
 */
export function tierForNode(node: EvolutionNode): number {
  return tierForLevel(node.requiredSkillLevel);
}

/** The human-readable tier label, e.g. "TIER 1". */
export function tierLabel(tierIndex: number): string {
  return `TIER ${tierIndex + 1}`;
}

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
  'tome_blood_mage': 'tome_blood_mage',
  'tome_arcane_archer': 'tome_arcane_archer',
  'tome_necromancer': 'tome_necromancer',
  // Starter-kit spelling (frontier-archetypes): the item id players actually
  // carry is 'tome_necromancy'; the gate tag stays 'tome_necromancer'.
  'tome_necromancy': 'tome_necromancer',
  'tome_paladin': 'tome_paladin',
  'tome_berserker': 'tome_berserker',
  'tome_druid': 'tome_druid',
  'tome_illusionist': 'tome_illusionist',
  'tome_technomancer': 'tome_technomancer',
  // Found tomes — item ids in the catalog/loot tables with no skill yet.
  'tome_ice_lance': 'tome_ice_lance',
  'tome_holy': 'tome_holy',
  'tome_earth_shatter': 'tome_earth_shatter',
  'tome_nature_bloom': 'tome_nature_bloom',
  'tome_void_rift': 'tome_void_rift',
  'tome_arcane_volley': 'tome_arcane_volley',
  ...MARATHON_TOME_TAGS,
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
  'tome_blood_mage': 'blood-mage' as SkillId,
  'tome_arcane_archer': 'arcane-archer' as SkillId,
  'tome_necromancer': 'necromancer' as SkillId,
  'tome_paladin': 'paladin' as SkillId,
  'tome_berserker': 'berserker' as SkillId,
  'tome_druid': 'druid' as SkillId,
  'tome_illusionist': 'illusionist' as SkillId,
  'tome_technomancer': 'technomancer' as SkillId,
  // Found tomes — each maps to its own skill definition.
  'tome_ice_lance': 'ice-lance' as SkillId,
  'tome_holy': 'holy' as SkillId,
  'tome_earth_shatter': 'earth-shatter' as SkillId,
  'tome_nature_bloom': 'nature-bloom' as SkillId,
  'tome_void_rift': 'void-rift' as SkillId,
  'tome_arcane_volley': 'arcane-volley' as SkillId,
  ...MARATHON_TOME_TAG_TO_SKILL_ID,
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

  const tome: TomeInstance = {
    instanceId: `tome_${Date.now()}_${Math.floor(rng() * 1000000)}`,
    itemId,
    tomeTag: tag,
    affixes,
    enhancementLevel: 0,
    maxEnhancement,
    colorTint,
    minCharacterLevel,
    acquiredAt: Date.now(),
    ...(previousOwner !== undefined ? { previousOwner } : {}),
  };
  return tome;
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
