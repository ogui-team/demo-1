/**
 * Progression — XP, levels, skill credits, and the skill tree.
 *
 * SINGLE SOURCE OF TRUTH for the numbers both sides need: the server awards and spends
 * (authority), the client predicts displays and validates UI affordances (can I click this
 * node?). Both read THIS file, so the curve cannot drift between them.
 *
 * THE MODEL
 * ---------
 * - XP accumulates from kills (mob + PvP), quests, and exploration. `levelForXp` inverts the
 *   curve; levels cap at 100.
 * - Each level-up grants skill credits: 1 base + a hoard bonus on the UNSPENT balance
 *   (`floor(unspent * HOARD_BONUS_RATE)`). Spending early is legal; saving compounds. That is
 *   the whole "punish early spending for pro builds" mechanic: a hoarder reaches the deep
 *   tree faster than a spender, but fights weaker while hoarding. The trade is the game.
 * - Skill nodes grant `AttributeModifier`s (the GAS vocabulary) per rank. Effects apply
 *   through the systems that already read those keys — no parallel stat pipeline.
 *
 * BRANCHES (the player's VIT/AGI/TEC/FOC, mapped onto keys that exist today):
 * - VIT / Vitality ...... MaxHealth, MaxShield, shield/HP sustain
 * - AGI / Agility ........ MoveSpeed, CritChance, AttackSpeed (ADS/reload/weapon-swap SPEED
 *   hooks live in WeaponSystem and are a follow-up; attack/cast speed works today)
 * - TEC / Technique ...... DamageMultiplier, Armor, Resistance (magazine/recoil hooks follow)
 * - FOC / Focus .......... MaxMana, ManaRegen, CooldownReduction
 */

/**
 * A skill rank's effect, in GAS vocabulary but WITHOUT importing it.
 *
 * `AttributeModifier` lives in the client's `CombatTypes`; importing client code into
 * shared-contracts would invert the layer order. So this is a structural twin: `attribute`
 * names a GAS `AttributeKey`, `op` is always `Add` (skill ranks grant flat bonuses —
 * multiplicative ranks would compound across respecs in ways nobody can audit), and the
 * applier maps it onto the real modifier type. Unknown attribute names are ignored at apply
 * time, so a newer tree degrades on an older client instead of crashing it.
 */
export interface SkillModifier {
  readonly attribute: string;
  readonly op: 'Add';
  readonly value: number;
}

/** Hard level cap. `levelForXp` never returns above this. */
export const PROGRESSION_MAX_LEVEL = 100;

/** Skill credits per level-up, before the hoard bonus. */
export const CREDITS_PER_LEVEL = 1;

/**
 * Hoard bonus rate on the unspent balance at level-up.
 *
 * 0.25: hoarding 4 unspent credits earns +1 bonus credit per level. Visible enough to reward
 * saving for deep-tree builds, small enough that spending is never "wrong".
 */
export const HOARD_BONUS_RATE = 0.25;

/**
 * Cumulative XP required to REACH `level`. Level 1 starts at 0.
 *
 * Curve: `floor(100 * (level - 1) ^ 1.6)`. L2 = 100 (≈7 tier-1 kills), L5 ≈ 920, L10 ≈ 3300,
 * L20 ≈ 11600, L50 ≈ 130k. Diablo-lite: early levels fly, deep levels grind.
 */
export function xpThresholdForLevel(level: number): number {
  if (level <= 1) return 0;
  const clamped = Math.min(level, PROGRESSION_MAX_LEVEL);
  return Math.floor(100 * Math.pow(clamped - 1, 1.6));
}

/** The level a cumulative XP total has earned, capped at `PROGRESSION_MAX_LEVEL`. */
export function levelForXp(xp: number): number {
  if (!(xp > 0)) return 1;
  let level = 1;
  while (level < PROGRESSION_MAX_LEVEL && xp >= xpThresholdForLevel(level + 1)) {
    level += 1;
  }
  return level;
}

/**
 * Skill credits earned by levelling from `fromLevel` (exclusive) to `toLevel` (inclusive),
 * given the unspent balance BEFORE the award.
 *
 * The hoard bonus compounds per level crossed: each level grants base + bonus-on-current,
 * and the bonus just granted counts as unspent for the NEXT level in the same jump (multi-
 * kill level-ups reward hoarders superlinearly, which is the point).
 */
export function creditsForLevelUps(fromLevel: number, toLevel: number, unspentBefore: number): number {
  if (toLevel <= fromLevel) return 0;
  let unspent = Math.max(0, Math.floor(unspentBefore));
  let earned = 0;
  for (let level = fromLevel + 1; level <= toLevel; level += 1) {
    const grant = CREDITS_PER_LEVEL + Math.floor(unspent * HOARD_BONUS_RATE);
    earned += grant;
    unspent += grant;
  }
  return earned;
}

/** XP for killing a pack mob of an archetype. Elites pay ~4x a common of their tier. */
export function mobXpForArchetype(archetypeId: string): number {
  if (archetypeId === 'pack_elite') return 90;
  if (archetypeId === 'pack_common_high') return 35;
  if (archetypeId === 'pack_common_mid') return 20;
  // Unknown archetypes pay the low-common rate rather than zero: a kill with no configured
  // value is a configuration gap, and zero XP would read as "this mob is worthless" rather
  // than "nobody priced this mob yet".
  return 10;
}

/** XP for a PvP kill. Flat: the victim's level does not discount the killer's aim. */
export const PVP_KILL_XP = 100;

// ── Skill tree ──────────────────────────────────────────────────────────────

export type CharacterClassId = 'vanguard' | 'ranger' | 'arcanist' | 'shared';

export interface SkillNodeDef {
  /** Stable id, persisted in `CharacterRecord.skills`. Renaming orphans spent points. */
  readonly id: string;
  /** Branch header in the UI. */
  readonly branch: 'VIT' | 'AGI' | 'TEC' | 'FOC';
  /** Character class this node belongs to. 'shared' = every class can take it. */
  readonly classId?: CharacterClassId;
  readonly name: string;
  readonly description: string;
  /** Max ranks purchasable. */
  readonly maxRanks: number;
  /** Credits per rank (flat across ranks — depth costs breadth, not arithmetic). */
  readonly costPerRank: number;
  /** Minimum character level for rank 1. */
  readonly requiredLevel: number;
  /** Prerequisite: [nodeId, ranks] that must be met before rank 1. */
  readonly requires?: readonly [string, number];
  /** One entry per rank: the modifiers rank N (1-based) ADDS (cumulative across ranks). */
  readonly ranks: ReadonlyArray<readonly SkillModifier[]>;
}

/**
 * Filter skill nodes for a specific class. Shared nodes are always included.
 */
export function skillNodesForClass(nodes: readonly SkillNodeDef[], classId: CharacterClassId): readonly SkillNodeDef[] {
  return nodes.filter((node) => (node.classId ?? 'shared') === classId || node.classId === 'shared');
}

/**
 * Validate a spend: returns null when legal, else a human-readable reason.
 * Pure — the server and the client's affordance check share it.
 */
export function canSpendSkillPoint(
  node: SkillNodeDef,
  currentRanks: number,
  characterLevel: number,
  unspentCredits: number,
  spentRanks: Readonly<Record<string, number>>,
): string | null {
  if (currentRanks >= node.maxRanks) return 'Already at max rank.';
  if (unspentCredits < node.costPerRank) return 'Not enough skill credits.';
  if (characterLevel < node.requiredLevel) return `Requires level ${node.requiredLevel}.`;
  if (node.requires) {
    const [reqId, reqRanks] = node.requires;
    if ((spentRanks[reqId] ?? 0) < reqRanks) {
      const reqNode = SKILL_NODES_BY_ID.get(reqId);
      return `Requires ${reqRanks} rank(s) in ${reqNode?.name ?? reqId}.`;
    }
  }
  return null;
}

function mod(attribute: string, value: number): SkillModifier {
  return { attribute, op: 'Add', value };
}

export const SKILL_NODES: readonly SkillNodeDef[] = [
  // ── VIT ──
  {
    id: 'vit_toughness', branch: 'VIT', name: 'Toughness',
    description: '+15 Max Health per rank.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 2,
    ranks: [[mod('MaxHealth', 15)], [mod('MaxHealth', 15)], [mod('MaxHealth', 15)], [mod('MaxHealth', 15)], [mod('MaxHealth', 15)]],
  },
  {
    id: 'vit_bulwark', branch: 'VIT', name: 'Bulwark',
    description: '+10 Max Shield per rank. Requires Toughness 2.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 4, requires: ['vit_toughness', 2],
    ranks: [[mod('MaxShield', 10)], [mod('MaxShield', 10)], [mod('MaxShield', 10)], [mod('MaxShield', 10)], [mod('MaxShield', 10)]],
  },
  {
    id: 'vit_second_wind', branch: 'VIT', name: 'Second Wind',
    description: '2% of damage dealt returns as health per rank. Requires Bulwark 2.',
    maxRanks: 3, costPerRank: 2, requiredLevel: 8, requires: ['vit_bulwark', 2],
    ranks: [[mod('LifeSteal', 0.02)], [mod('LifeSteal', 0.02)], [mod('LifeSteal', 0.02)]],
  },
  // ── AGI ──
  {
    id: 'agi_swiftness', branch: 'AGI', name: 'Swiftness',
    description: '+4% movement speed per rank.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 2,
    ranks: [[mod('MoveSpeed', 0.24)], [mod('MoveSpeed', 0.24)], [mod('MoveSpeed', 0.24)], [mod('MoveSpeed', 0.24)], [mod('MoveSpeed', 0.24)]],
  },
  {
    id: 'agi_predator', branch: 'AGI', name: 'Predator',
    description: '+3% crit chance per rank. Requires Swiftness 2.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 4, requires: ['agi_swiftness', 2],
    ranks: [[mod('CritChance', 0.03)], [mod('CritChance', 0.03)], [mod('CritChance', 0.03)], [mod('CritChance', 0.03)], [mod('CritChance', 0.03)]],
  },
  {
    id: 'agi_frenzy', branch: 'AGI', name: 'Frenzy',
    description: '+6% attack speed per rank. Requires Predator 2.',
    maxRanks: 3, costPerRank: 2, requiredLevel: 8, requires: ['agi_predator', 2],
    ranks: [[mod('AttackSpeed', 0.06)], [mod('AttackSpeed', 0.06)], [mod('AttackSpeed', 0.06)]],
  },
  // ── TEC ──
  {
    id: 'tec_power', branch: 'TEC', name: 'Firepower',
    description: '+5% damage per rank.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 2,
    ranks: [[mod('DamageMultiplier', 0.05)], [mod('DamageMultiplier', 0.05)], [mod('DamageMultiplier', 0.05)], [mod('DamageMultiplier', 0.05)], [mod('DamageMultiplier', 0.05)]],
  },
  {
    id: 'tec_plating', branch: 'TEC', name: 'Plating',
    description: '+8 Armor per rank. Requires Firepower 2.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 4, requires: ['tec_power', 2],
    ranks: [[mod('Armor', 8)], [mod('Armor', 8)], [mod('Armor', 8)], [mod('Armor', 8)], [mod('Armor', 8)]],
  },
  {
    id: 'tec_overclock', branch: 'TEC', name: 'Overclock',
    description: '+25% crit damage per rank. Requires Plating 2.',
    maxRanks: 3, costPerRank: 2, requiredLevel: 8, requires: ['tec_plating', 2],
    ranks: [[mod('CritDamage', 0.25)], [mod('CritDamage', 0.25)], [mod('CritDamage', 0.25)]],
  },
  // ── FOC ──
  {
    id: 'foc_channel', branch: 'FOC', name: 'Channel',
    description: '+20 Max Mana per rank.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 2,
    ranks: [[mod('MaxMana', 20)], [mod('MaxMana', 20)], [mod('MaxMana', 20)], [mod('MaxMana', 20)], [mod('MaxMana', 20)]],
  },
  {
    id: 'foc_flow', branch: 'FOC', name: 'Flow',
    description: '+0.8 mana regen per second per rank. Requires Channel 2.',
    maxRanks: 5, costPerRank: 1, requiredLevel: 4, requires: ['foc_channel', 2],
    ranks: [[mod('ManaRegen', 0.8)], [mod('ManaRegen', 0.8)], [mod('ManaRegen', 0.8)], [mod('ManaRegen', 0.8)], [mod('ManaRegen', 0.8)]],
  },
  {
    id: 'foc_mastery', branch: 'FOC', name: 'Mastery',
    description: 'Abilities recharge 5% faster per rank. Requires Flow 2.',
    maxRanks: 3, costPerRank: 2, requiredLevel: 8, requires: ['foc_flow', 2],
    ranks: [[mod('CooldownReduction', 0.05)], [mod('CooldownReduction', 0.05)], [mod('CooldownReduction', 0.05)]],
  },
];

/** Node lookup by id. Built once — the tree is static content. */
export const SKILL_NODES_BY_ID: ReadonlyMap<string, SkillNodeDef> = new Map(
  SKILL_NODES.map((node) => [node.id, node]),
);

/**
 * Flatten spent ranks into the modifier list both sides apply.
 * Ranks are cumulative: rank 3 of a node contributes ranks[0..2].
 */
export function modifiersForSpentSkills(spent: Readonly<Record<string, number>>): SkillModifier[] {
  const out: SkillModifier[] = [];
  for (const [nodeId, ranks] of Object.entries(spent)) {
    const node = SKILL_NODES_BY_ID.get(nodeId);
    if (!node) continue;
    const clamped = Math.max(0, Math.min(node.maxRanks, Math.floor(ranks)));
    for (let rank = 0; rank < clamped; rank += 1) {
      const rankMods = node.ranks[rank];
      if (rankMods) out.push(...rankMods);
    }
  }
  return out;
}
