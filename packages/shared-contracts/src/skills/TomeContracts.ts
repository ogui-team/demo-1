/**
 * Tome contracts — the ONE rule that decides whether a spell tome grants its
 * skill, and how tome progression bends that skill's numbers.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Tomes were possession flags: hold `tome_fireball`, cast `fireball`. There
 * was no per-instance progression, no level/attribute requirement, and no
 * server-side authority over any of it. This file defines the model the rest
 * of the feature is built on:
 *
 *   1. A tome is an ARTIFACT, not a consumable. Its progression (`rank`, `xp`,
 *      `upgrades`) lives on the item instance (`TomeInstanceState` in
 *      `items/ItemContracts.ts`). Losing the tome loses the *access*, never
 *      the progress — pick the same tome back up and everything is intact.
 *
 *   2. Access is a pure function of three things: the tome is held, the
 *      character's level meets the requirement, and the character's Frontier
 *      attributes (`strength | dexterity | vitality | energy`, the real
 *      `FrontierAttributeAllocation` in `frontier-archetypes.ts`) meet the
 *      requirement. `evaluateTomeEligibility` is that function — pure, total,
 *      and shared: the client uses it to render locked/unlocked hotbar slots
 *      with reasons, the server uses the identical code to refuse casts.
 *      One rule, two callers, no drift.
 *
 *   3. Tome upgrades bend the skill's numbers through `resolveTomeModifiers`
 *      (absolute values from the base definition) and
 *      `applyTomeModifiersToResolved` (the same scaling applied on top of an
 *      already-resolved build — the client bridge point). Both are pure.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * Ownership/mutation. This file reads tome state; it never grants XP to a
 * player-facing system or touches an inventory. `ServerTomeService`
 * (server) owns mutation and authority; the client bridge (2-systems) owns
 * reactivity. The XP/rank arithmetic below is pure data math both sides use.
 *
 * The tome→skill mapping itself is NOT redefined here: `TOME_TAG_TO_SKILL_ID`
 * in `skillBuild.ts` remains the owner of "which skill does this tome item
 * teach". This file joins requirements and upgrade nodes onto that mapping,
 * so the two tables cannot disagree about the skill a tome teaches.
 */

import type {
  FrontierArchetypeId,
  FrontierAttributeAllocation,
} from '../gameplay/frontier-archetypes';
import {
  TOME_TAG_TO_SKILL_ID,
  type ResolvedSkill,
  type SkillDefinitionEntry,
  type SkillId,
} from '../gameplay/skillBuild';
import type { TomeInstanceState } from '../items/ItemContracts';
import { marathonTomeRequirementsObject } from '../gameplay/tome-marathon';

// ─────────────────────────────────────────────────────────────────────────────
// Requirements & links
// ─────────────────────────────────────────────────────────────────────────────

/** A Frontier primary an tome requirement can demand. The real allocation keys — SSOT is `frontier-archetypes.ts`. */
export type TomeAttributeKey = keyof FrontierAttributeAllocation;

/** What a character must be to wield a tome's skill at all. */
export interface TomeRequirement {
  readonly skillId: SkillId;
  readonly minLevel: number;
  /** Minimum per-attribute totals. Absent attribute = no demand on it. */
  readonly minAttributes?: Readonly<Partial<FrontierAttributeAllocation>>;
  /** Archetypes allowed to use this tome. Absent = every archetype. */
  readonly allowedArchetypes?: readonly FrontierArchetypeId[];
}

/** The axes a tome upgrade can bend. `upgrades` records are keyed by these. */
export type TomeUpgradeAxis = 'damage' | 'cooldown' | 'mana_cost' | 'range' | 'aoe';

/**
 * One purchasable tome upgrade node.
 *
 * `perRankBonus` is a signed FRACTION per purchased point: damage/aoe/range
 * are positive (multiplier grows), cooldown/mana_cost are negative
 * (multiplier shrinks). `requiredRank` is the tome rank that unlocks buying
 * it — upgrades are gated by the tome's own progression, not the character's.
 */
export interface TomeUpgradeNode {
  readonly id: TomeUpgradeAxis;
  readonly label: string;
  readonly perRankBonus: number;
  readonly maxRanks: number;
  readonly requiredRank: number;
}

/** The standard node set every tome link carries. */
export const STANDARD_TOME_UPGRADE_NODES: readonly TomeUpgradeNode[] = [
  { id: 'damage', label: 'Potency', perRankBonus: 0.08, maxRanks: 10, requiredRank: 1 },
  { id: 'mana_cost', label: 'Efficiency', perRankBonus: -0.05, maxRanks: 10, requiredRank: 1 },
  { id: 'cooldown', label: 'Swiftness', perRankBonus: -0.06, maxRanks: 10, requiredRank: 2 },
  { id: 'range', label: 'Reach', perRankBonus: 0.04, maxRanks: 5, requiredRank: 3 },
  { id: 'aoe', label: 'Breadth', perRankBonus: 0.08, maxRanks: 5, requiredRank: 4 },
];

/** Tome item id + skill + requirement + upgrade nodes. The full binding for one teachable tome. */
export interface TomeSkillLink {
  readonly tomeItemId: string;
  readonly skillId: SkillId;
  readonly requirement: TomeRequirement;
  readonly upgradeNodes: readonly TomeUpgradeNode[];
}

/**
 * Requirement table, keyed by tome item id.
 *
 * Starter tomes (the ones archetypes grant at spawn — fireball, frost nova,
 * poison seed, necromancy) carry bars their owning archetype's BASE allocation
 * already meets, so a fresh character can cast with the book they were handed.
 * Found tomes ask more: later levels, and the attribute the skill actually
 * feeds on. A tome item with no row here has no link — `linkForTomeItemId`
 * returns null and the item teaches nothing in this system (observable, not
 * silently defaulted to some other skill).
 */
const TOME_REQUIREMENTS: Readonly<Record<string, {
  readonly minLevel: number;
  readonly minAttributes?: Readonly<Partial<FrontierAttributeAllocation>>;
}>> = {
  // Archetype starters — bars at or below each owner's base allocation.
  tome_fireball: { minLevel: 1, minAttributes: { energy: 8 } },
  tome_frost_nova: { minLevel: 1, minAttributes: { energy: 12 } },
  tome_poison_seed: { minLevel: 1, minAttributes: { dexterity: 12 } },
  tome_necromancer: { minLevel: 1, minAttributes: { energy: 10 } },
  // Found tomes — the walk to reach them is part of the price.
  tome_storm: { minLevel: 5, minAttributes: { energy: 14 } },
  tome_shadow_clone: { minLevel: 3, minAttributes: { dexterity: 12 } },
  tome_laser_bolt: { minLevel: 8, minAttributes: { energy: 16 } },
  tome_root_grasp: { minLevel: 4, minAttributes: { vitality: 12 } },
  tome_snowstorm: { minLevel: 6, minAttributes: { energy: 14 } },
  tome_spirit_walk: { minLevel: 3, minAttributes: { dexterity: 10 } },
  tome_curse_of_one: { minLevel: 10, minAttributes: { energy: 18 } },
  tome_blood_mage: { minLevel: 5, minAttributes: { vitality: 14 } },
  tome_arcane_archer: { minLevel: 4, minAttributes: { dexterity: 14 } },
  tome_paladin: { minLevel: 5, minAttributes: { strength: 12 } },
  tome_berserker: { minLevel: 3, minAttributes: { strength: 12 } },
  tome_druid: { minLevel: 5, minAttributes: { vitality: 12 } },
  tome_illusionist: { minLevel: 4, minAttributes: { dexterity: 12 } },
  tome_technomancer: { minLevel: 8, minAttributes: { energy: 14 } },
  // Found tomes — each has a requirement row keyed by its item id.
  tome_ice_lance: { minLevel: 4, minAttributes: { energy: 12 } },
  tome_holy: { minLevel: 5, minAttributes: { strength: 12 } },
  tome_earth_shatter: { minLevel: 4, minAttributes: { vitality: 14 } },
  tome_nature_bloom: { minLevel: 5, minAttributes: { vitality: 12 } },
  tome_void_rift: { minLevel: 8, minAttributes: { energy: 14 } },
  tome_arcane_volley: { minLevel: 8, minAttributes: { energy: 16 } },
  ...marathonTomeRequirementsObject(),
};

function buildTomeSkillLinks(): readonly TomeSkillLink[] {
  const links: TomeSkillLink[] = [];
  for (const tomeItemId of Object.keys(TOME_REQUIREMENTS)) {
    const skillId = TOME_TAG_TO_SKILL_ID[tomeItemId];
    if (!skillId) continue; // Requirement without a taught skill is dead config; skip loudly at build time via tests.
    const req = TOME_REQUIREMENTS[tomeItemId]!;
    links.push({
      tomeItemId,
      skillId,
      requirement: {
        skillId,
        minLevel: req.minLevel,
        ...(req.minAttributes ? { minAttributes: req.minAttributes } : {}),
      },
      upgradeNodes: STANDARD_TOME_UPGRADE_NODES,
    });
  }
  return links;
}

/** Every tome→skill link. Built once — static content, like `SKILL_DEFINITIONS`. */
export const TOME_SKILL_LINKS: readonly TomeSkillLink[] = buildTomeSkillLinks();

const tomeLinksByItemId = new Map<string, TomeSkillLink>(
  TOME_SKILL_LINKS.map((link) => [link.tomeItemId, link]),
);
// Starter-kit spelling alias: players carry 'tome_necromancy' (the id in
// frontier-archetypes starter kits and archetypes.ts), while the link's
// canonical tomeItemId is the gate tag 'tome_necromancer' (skillBuild).
// Without this alias the graveborn starter tome resolves to no link and
// the necromancer skill is uncastable for its intended owner.
const necromancerLink = tomeLinksByItemId.get('tome_necromancer');
if (necromancerLink) tomeLinksByItemId.set('tome_necromancy', necromancerLink);

/** Links by tome item id — the lookup the inventory/hotbar path takes. */
export const TOME_SKILL_LINKS_BY_TOME_ITEM_ID: ReadonlyMap<string, TomeSkillLink> = tomeLinksByItemId;

/** Links by skill id — the lookup the cast-validation path takes. */
export const TOME_SKILL_LINKS_BY_SKILL_ID: ReadonlyMap<string, TomeSkillLink> = new Map(
  TOME_SKILL_LINKS.map((link) => [link.skillId as string, link]),
);

/** The link for a tome item id, or null when this item teaches no tome-gated skill. */
export function linkForTomeItemId(itemId: string): TomeSkillLink | null {
  return TOME_SKILL_LINKS_BY_TOME_ITEM_ID.get(itemId) ?? null;
}

/** The link for a skill id, or null when the skill is not tome-gated. */
export function linkForSkillId(skillId: string): TomeSkillLink | null {
  return TOME_SKILL_LINKS_BY_SKILL_ID.get(skillId) ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Eligibility
// ─────────────────────────────────────────────────────────────────────────────

/** The character facts eligibility reads. A snapshot, not a live character reference. */
export interface TomePlayerSnapshot {
  readonly level: number;
  readonly allocation: FrontierAttributeAllocation;
  readonly archetypeId?: FrontierArchetypeId;
}

/**
 * One reason a tome does NOT grant its skill. A closed union on purpose: the
 * hotbar renders a locked slot from these, and an open `{ reason: string }`
 * would let a typo'd reason render as blank forever.
 */
export type TomeEligibilityFailure =
  | { readonly kind: 'no-tome' }
  | { readonly kind: 'wrong-skill'; readonly requiredSkillId: SkillId; readonly actualSkillId: string }
  | { readonly kind: 'level-too-low'; readonly requiredLevel: number; readonly actualLevel: number }
  | { readonly kind: 'attribute-too-low'; readonly attribute: TomeAttributeKey; readonly required: number; readonly actual: number }
  | { readonly kind: 'wrong-archetype'; readonly allowed: readonly FrontierArchetypeId[]; readonly actual: FrontierArchetypeId | undefined };

export interface TomeEligibilityResult {
  readonly ok: boolean;
  /** Every failure found, not just the first — a locked slot should say all of what is missing. */
  readonly failures: readonly TomeEligibilityFailure[];
}

/**
 * May this character cast this tome's skill right now?
 *
 * Pure and total. `tomeState` is the carried tome's instance state, or
 * null/undefined when the character holds no such tome — possession is part
 * of the question, so "which tome" is answered by the caller extracting the
 * matching instance, and "do you hold it at all" is answered here.
 *
 * All failures are collected: a character who is both under-level and
 * under-energy sees both reasons, because fixing one silently exposing the
 * other is a second locked-slot surprise.
 */
export function evaluateTomeEligibility(
  requirement: TomeRequirement,
  tomeState: TomeInstanceState | null | undefined,
  snapshot: TomePlayerSnapshot,
): TomeEligibilityResult {
  const failures: TomeEligibilityFailure[] = [];

  if (!tomeState) {
    failures.push({ kind: 'no-tome' });
  } else if (tomeState.skillId !== requirement.skillId) {
    failures.push({
      kind: 'wrong-skill',
      requiredSkillId: requirement.skillId,
      actualSkillId: tomeState.skillId,
    });
  }

  if (snapshot.level < requirement.minLevel) {
    failures.push({
      kind: 'level-too-low',
      requiredLevel: requirement.minLevel,
      actualLevel: snapshot.level,
    });
  }

  const minAttributes = requirement.minAttributes;
  if (minAttributes) {
    for (const attribute of Object.keys(minAttributes) as TomeAttributeKey[]) {
      const required = minAttributes[attribute];
      const actual = snapshot.allocation[attribute];
      if (required !== undefined && actual < required) {
        failures.push({ kind: 'attribute-too-low', attribute, required, actual });
      }
    }
  }

  const allowed = requirement.allowedArchetypes;
  if (allowed && allowed.length > 0) {
    const actual = snapshot.archetypeId;
    if (!actual || !allowed.includes(actual)) {
      failures.push({ kind: 'wrong-archetype', allowed, actual });
    }
  }

  return { ok: failures.length === 0, failures };
}

/** One-line human reason for a locked slot / refused cast. The UI renders this verbatim. */
export function describeTomeEligibilityFailure(failure: TomeEligibilityFailure): string {
  switch (failure.kind) {
    case 'no-tome':
      return 'Tome missing';
    case 'wrong-skill':
      return 'Wrong tome';
    case 'level-too-low':
      return 'Requires level ' + failure.requiredLevel;
    case 'attribute-too-low':
      return 'Requires ' + failure.required + ' ' + failure.attribute;
    case 'wrong-archetype':
      return 'Not for your path';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// XP / rank arithmetic (pure — the server owns mutation, this owns the math)
// ─────────────────────────────────────────────────────────────────────────────

/** Tome XP per rank. Rank-ups grant one upgrade point each. */
export const TOME_XP_PER_RANK = 100;

/** Hard tome rank cap. */
export const TOME_MAX_RANK = 20;

/** The tome rank a total XP amount has earned, capped at `TOME_MAX_RANK`. */
export function tomeRankForXp(xp: number): number {
  if (!(xp > 0)) return 1;
  return Math.min(TOME_MAX_RANK, 1 + Math.floor(xp / TOME_XP_PER_RANK));
}

/** Cumulative tome XP required to REACH `rank`. Rank 1 starts at 0. */
export function tomeXpForRank(rank: number): number {
  return Math.max(0, Math.floor(rank) - 1) * TOME_XP_PER_RANK;
}

/**
 * Apply gained XP to a tome state. Pure: returns a NEW state; the input is
 * never mutated (the server persists the result, the client previews it).
 *
 * `pointsGranted` is the number of upgrade points the rank-ups in this grant
 * earned. XP above the cap still accumulates in `xp` but grants no further
 * points — the rank is the cap, not the number.
 */
export function grantTomeXp(
  state: TomeInstanceState,
  gained: number,
): { readonly state: TomeInstanceState; readonly rankedUp: boolean; readonly pointsGranted: number } {
  const amount = Number.isFinite(gained) ? Math.max(0, Math.floor(gained)) : 0;
  const xp = state.xp + amount;
  const rank = Math.max(state.rank, tomeRankForXp(xp));
  const pointsGranted = Math.max(0, rank - state.rank);
  return {
    state: {
      ...state,
      xp,
      rank,
      unspentPoints: state.unspentPoints + pointsGranted,
    },
    rankedUp: pointsGranted > 0,
    pointsGranted,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Modifier resolution (rank scaling + purchased upgrades)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Per-rank tome scaling. Rank bends the skill on its own; purchased upgrade
 * points then bend it further along their axis. The fractions mirror the
 * spirit of the skill-build resolver's level scaling (damage grows fastest,
 * cooldown/mana ease down gently) without sharing its constants — tome rank
 * is a separate progression axis from skill level.
 */
const TOME_RANK_SCALING = {
  damagePerRank: 0.06,
  cooldownReductionPerRank: 0.012,
  manaReductionPerRank: 0.008,
  rangePerRank: 0.01,
} as const;

/** Absolute skill numbers after tome rank + upgrades. What execution reads. */
export interface TomeResolvedModifiers {
  readonly damage: number;
  readonly cooldownMs: number;
  readonly manaCost: number;
  readonly range: number;
  readonly areaRadius: number;
}

interface TomeMultipliers {
  readonly damage: number;
  readonly cooldown: number;
  readonly manaCost: number;
  readonly range: number;
  readonly aoe: number;
}

function purchasedPoints(state: TomeInstanceState | null | undefined, axis: TomeUpgradeAxis): number {
  if (!state) return 0;
  const points = state.upgrades[axis];
  return typeof points === 'number' && Number.isFinite(points) && points > 0 ? Math.floor(points) : 0;
}

function nodeBonus(nodes: readonly TomeUpgradeNode[], axis: TomeUpgradeAxis): number {
  for (const node of nodes) {
    if (node.id === axis) return node.perRankBonus;
  }
  return 0;
}

function clampPoints(points: number, nodes: readonly TomeUpgradeNode[], axis: TomeUpgradeAxis): number {
  for (const node of nodes) {
    if (node.id === axis) return Math.min(points, node.maxRanks);
  }
  return points;
}

/**
 * The five multipliers a tome state implies.
 *
 * A null state (no tome held) is the identity — eligibility already refuses
 * the cast, and modifiers must still be safe to compute for previews.
 * Cooldown/mana multipliers are floored so no combination of rank + upgrades
 * can produce a zero-cost instant-recast loop.
 */
function tomeMultipliers(
  tomeState: TomeInstanceState | null | undefined,
  nodes: readonly TomeUpgradeNode[],
): TomeMultipliers {
  if (!tomeState) {
    return { damage: 1, cooldown: 1, manaCost: 1, range: 1, aoe: 1 };
  }
  const rankSteps = Math.max(0, Math.floor(tomeState.rank) - 1);
  const damagePoints = clampPoints(purchasedPoints(tomeState, 'damage'), nodes, 'damage');
  const cooldownPoints = clampPoints(purchasedPoints(tomeState, 'cooldown'), nodes, 'cooldown');
  const manaPoints = clampPoints(purchasedPoints(tomeState, 'mana_cost'), nodes, 'mana_cost');
  const rangePoints = clampPoints(purchasedPoints(tomeState, 'range'), nodes, 'range');
  const aoePoints = clampPoints(purchasedPoints(tomeState, 'aoe'), nodes, 'aoe');

  return {
    damage: (1 + TOME_RANK_SCALING.damagePerRank * rankSteps)
      * (1 + nodeBonus(nodes, 'damage') * damagePoints),
    cooldown: Math.max(0.1, (1 - TOME_RANK_SCALING.cooldownReductionPerRank * rankSteps)
      * (1 + nodeBonus(nodes, 'cooldown') * cooldownPoints)),
    manaCost: Math.max(0, (1 - TOME_RANK_SCALING.manaReductionPerRank * rankSteps)
      * (1 + nodeBonus(nodes, 'mana_cost') * manaPoints)),
    range: (1 + TOME_RANK_SCALING.rangePerRank * rankSteps)
      * (1 + nodeBonus(nodes, 'range') * rangePoints),
    aoe: 1 + nodeBonus(nodes, 'aoe') * aoePoints,
  };
}

/**
 * Scaled absolute numbers for a skill definition under a tome state.
 *
 * This is the base-definition view: rank-1 tome with no upgrades returns the
 * definition's own numbers unchanged, so a fresh tome never silently buffs or
 * nerfs the skill it teaches. `areaRadius` comes from the delivery config
 * (0 for non-area skills, where the aoe axis then has nothing to scale
 * — it stays 0 rather than inventing a radius a projectile never had).
 */
export function resolveTomeModifiers(
  def: SkillDefinitionEntry,
  tomeState: TomeInstanceState | null | undefined,
  upgradeNodes: readonly TomeUpgradeNode[] = STANDARD_TOME_UPGRADE_NODES,
): TomeResolvedModifiers {
  const m = tomeMultipliers(tomeState, upgradeNodes);
  return {
    damage: def.base.damage * m.damage,
    cooldownMs: def.base.cooldownMs * m.cooldown,
    manaCost: def.base.manaCost * m.manaCost,
    range: def.base.range * m.range,
    areaRadius: (def.delivery.areaRadius ?? 0) * m.aoe,
  };
}

/**
 * Apply a tome state onto an already-resolved skill — the client bridge.
 *
 * `SkillBuildResolver` resolves Definition + SkillProgress into a
 * `ResolvedSkill` without knowing tomes exist. This layers tome rank +
 * upgrades on top multiplicatively, so the execution pipeline
 * (`AbilitySystem.activateResolvedSkill`) receives tome-bent numbers through
 * the exact same path as build-bent ones. A null state returns the input
 * untouched (same reference — callers can identity-check for "no tome").
 */
export function applyTomeModifiersToResolved(
  resolved: ResolvedSkill,
  tomeState: TomeInstanceState | null | undefined,
  upgradeNodes: readonly TomeUpgradeNode[] = STANDARD_TOME_UPGRADE_NODES,
): ResolvedSkill {
  if (!tomeState) return resolved;
  const m = tomeMultipliers(tomeState, upgradeNodes);
  return {
    ...resolved,
    damage: resolved.damage * m.damage,
    cooldownMs: resolved.cooldownMs * m.cooldown,
    manaCost: resolved.manaCost * m.manaCost,
    range: resolved.range * m.range,
    areaRadius: resolved.areaRadius > 0 ? resolved.areaRadius * m.aoe : resolved.areaRadius,
    projectileRadius: resolved.deliveryType === 'projectile' && resolved.projectileRadius > 0
      ? resolved.projectileRadius * m.aoe
      : resolved.projectileRadius,
  };
}
