/**
 * Tome Marathon — data-driven generator for the 300-skill world-spawn tome set.
 *
 * OWNERSHIP (one mapping, one owner — see AGENTS.md §3):
 * This module owns the marathon skill vocabulary (300 original fantasy names
 * across 10 archetypes × 10 elements × 3 phases) and the DERIVED structures
 * every marathon skill needs. `skillBuild.ts` remains the single merge point:
 * it imports the generated arrays and folds them into its own tables. No
 * other file may ask "which skill does a marathon tome teach".
 *
 * WHY A GENERATOR:
 * 300 skills × 7 wiring points would be ~7000 hand-written lines. The
 * marathon spec is a compact vocabulary (30 element words + 30 archetype
 * words) expanded into SkillDefinitionEntry / TOME_TAGS / TOME_TAG_TO_SKILL_ID /
 * TOME_REQUIREMENTS / EvolutionGraph / CatalogItem / AureliaSkillDefinition
 * by pure builders. The builder is total: every derived row is consistent
 * with every other row by construction, and the integrity test
 * (test/client/gameplay/TomeMarathon.integrity.test.ts) asserts that.
 *
 * MECHANICS (Phase 2/3):
 * Phase 2 rows carry `mechanic: 'linked-nodes' | 'moving-spawn' | 'two-stage'`
 * in their tags so AbilitySystem handlers can dispatch on it.
 * Phase 3 rows carry `mechanic: 'terrain-shift' | 'mega-construct' | 'chain-trigger'`.
 * The mechanic is DATA in the skill's tag list — interpretation lives in
 * 2-systems AbilitySystem, never here.
 */

import type {
  BuildModifier,
  EvolutionGraph,
  EvolutionMilestone,
  EvolutionNode,
  EvolutionNodeId,
  SkillDefinitionEntry,
  SkillId,
} from './skillBuild';
import type { CatalogItem } from './item-catalog';
import type { ItemCategory } from './equipment';
import type { AureliaSkillDefinition } from './aurelia-economy';
import type { FrontierAttributeAllocation } from './frontier-archetypes';

// ─────────────────────────────────────────────────────────────────────────────
// Vocabulary
// ─────────────────────────────────────────────────────────────────────────────

export const MARATHON_ELEMENTS = [
  'fire', 'frost', 'nature', 'shadow', 'holy', 'arcane', 'void', 'lightning', 'blood', 'earth',
] as const;
export type MarathonElement = (typeof MARATHON_ELEMENTS)[number];

export const MARATHON_ARCHETYPES = [
  'blocker', 'enclosure', 'trap', 'cloud', 'tether',
  'sentry', 'clone', 'portal', 'seal', 'swarm',
] as const;
export type MarathonArchetype = (typeof MARATHON_ARCHETYPES)[number];

export type MarathonPhase = 1 | 2 | 3;

export type MarathonMechanic =
  | 'foundation'
  | 'linked-nodes'
  | 'moving-spawn'
  | 'two-stage'
  | 'terrain-shift'
  | 'mega-construct'
  | 'chain-trigger';

/**
 * Element word per phase. Index 0 = phase 1, 1 = phase 2, 2 = phase 3.
 * Every (element, phase) pair gets a distinct word so all 300 names are unique.
 */
const ELEMENT_WORD: Readonly<Record<MarathonElement, readonly [string, string, string]>> = {
  fire:      ['Cinder', 'Ember', 'Infernal'],
  frost:     ['Rime', 'Hoarfrost', 'Glacial'],
  nature:    ['Thorn', 'Bramble', 'Verdant'],
  shadow:    ['Umbral', 'Gloom', 'Duskveil'],
  holy:      ['Hallowed', 'Seraphic', 'Radiant'],
  arcane:    ['Glyph', 'Runic', 'Prismatic'],
  void:      ['Null', 'Entropic', 'Nihility'],
  lightning: ['Storm', 'Volt', 'Fulminic'],
  blood:     ['Crimson', 'Marrow', 'Visceral'],
  earth:     ['Stone', 'Basalt', 'Monolithic'],
};

/**
 * Archetype word per phase. Index 0 = phase 1, 1 = phase 2, 2 = phase 3.
 */
const ARCHETYPE_WORD: Readonly<Record<MarathonArchetype, readonly [string, string, string]>> = {
  blocker:   ['Bastion', 'Bulwark', 'Rampart'],
  enclosure: ['Cage', 'Vault', 'Dome'],
  trap:      ['Snare', 'Pit', 'Field'],
  cloud:     ['Mist', 'Haze', 'Veil'],
  tether:    ['Leash', 'Chain', 'Bond'],
  sentry:    ['Sentinel', 'Warden', 'Turret'],
  clone:     ['Echo', 'Copy', 'Mirror'],
  portal:    ['Gate', 'Rift', 'Passage'],
  seal:      ['Bind', 'Lock', 'Suppression'],
  swarm:     ['Swarm', 'Horde', 'Legion'],
};

/**
 * Primary Frontier attribute per element — distributes evenly:
 * energy 3 (fire, arcane, void), dexterity 3 (frost, shadow, lightning),
 * vitality 2 (nature, blood), strength 2 (holy, earth).
 */
const PRIMARY_ATTRIBUTE: Readonly<Record<MarathonElement, keyof FrontierAttributeAllocation>> = {
  fire: 'energy',
  frost: 'dexterity',
  nature: 'vitality',
  shadow: 'dexterity',
  holy: 'strength',
  arcane: 'energy',
  void: 'energy',
  lightning: 'dexterity',
  blood: 'vitality',
  earth: 'strength',
};

/** Delivery type per archetype — decided here, once. */
const DELIVERY_BY_ARCHETYPE: Readonly<Record<MarathonArchetype, 'projectile' | 'hitscan' | 'area' | 'self' | 'summon'>> = {
  blocker: 'area',
  enclosure: 'area',
  trap: 'area',
  cloud: 'area',
  tether: 'projectile',
  sentry: 'summon',
  clone: 'summon',
  portal: 'self',
  seal: 'hitscan',
  swarm: 'summon',
};

/**
 * Mechanic per phase/milestone block. Phase 1 is foundation; Phase 2 splits
 * into three mechanic thirds; Phase 3 likewise.
 */
function mechanicForPhaseBlock(phase: MarathonPhase, withinPhaseIndex: number): MarathonMechanic {
  if (phase === 1) return 'foundation';
  const third = Math.floor(withinPhaseIndex / 33.34);
  if (phase === 2) {
    if (third === 0) return 'linked-nodes';
    if (third === 1) return 'moving-spawn';
    return 'two-stage';
  }
  if (third === 0) return 'terrain-shift';
  if (third === 1) return 'mega-construct';
  return 'chain-trigger';
}

// ─────────────────────────────────────────────────────────────────────────────
// Numeric derivations (pure)
// ─────────────────────────────────────────────────────────────────────────────

/** Phase base level + quarter-index step. P1: 1-25, P2: 10-34, P3: 22-46. */
function minLevelFor(phase: MarathonPhase, withinPhaseIndex: number): number {
  const base = phase === 1 ? 1 : phase === 2 ? 10 : 22;
  return base + Math.floor(withinPhaseIndex / 4);
}

/** Attribute bar scales with the level it gates: 8 + level/2. */
function attributeValueFor(minLevel: number): number {
  return 8 + Math.floor(minLevel / 2);
}

/** Base damage by element, scaled ×1 / ×1.5 / ×2 per phase. */
const ELEMENT_DAMAGE: Readonly<Record<MarathonElement, number>> = {
  fire: 50, frost: 35, nature: 30, shadow: 25, holy: 30,
  arcane: 40, void: 45, lightning: 50, blood: 35, earth: 40,
};

function damageFor(element: MarathonElement, phase: MarathonPhase): number {
  return Math.round(ELEMENT_DAMAGE[element] * (phase === 1 ? 1 : phase === 2 ? 1.5 : 2));
}

/** Mana cost by archetype. */
const MANA_BY_ARCHETYPE: Readonly<Record<MarathonArchetype, number>> = {
  blocker: 40, enclosure: 45, trap: 30, cloud: 35, tether: 25,
  sentry: 50, clone: 60, portal: 35, seal: 30, swarm: 55,
};

/** Cooldown by archetype (ms). */
const COOLDOWN_BY_ARCHETYPE: Readonly<Record<MarathonArchetype, number>> = {
  blocker: 12000, enclosure: 15000, trap: 8000, cloud: 10000, tether: 6000,
  sentry: 20000, clone: 25000, portal: 10000, seal: 12000, swarm: 18000,
};

/** Cast time by archetype (ms). */
const CAST_TIME_BY_ARCHETYPE: Readonly<Record<MarathonArchetype, number>> = {
  blocker: 1000, enclosure: 1500, trap: 800, cloud: 1200, tether: 600,
  sentry: 2000, clone: 1500, portal: 1000, seal: 1000, swarm: 1800,
};

/** Range by delivery type. */
const RANGE_BY_DELIVERY: Readonly<Record<string, number>> = {
  area: 30, projectile: 40, summon: 20, self: 0, hitscan: 50,
};

// ─────────────────────────────────────────────────────────────────────────────
// Spec row
// ─────────────────────────────────────────────────────────────────────────────

export interface MarathonSkillSpec {
  readonly n: number;
  readonly skillId: SkillId;
  readonly name: string;
  readonly tomeItemId: string;
  readonly element: MarathonElement;
  readonly archetype: MarathonArchetype;
  readonly phase: MarathonPhase;
  readonly mechanic: MarathonMechanic;
  readonly minLevel: number;
  readonly minAttribute: keyof FrontierAttributeAllocation;
  readonly minAttributeValue: number;
}

function kebab(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '-');
}

function snake(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '_');
}

/** The full 300-row spec, derived from the vocabulary — no hand-typed rows. */
export const MARATHON_SPEC: readonly MarathonSkillSpec[] = (function build(): MarathonSkillSpec[] {
  const rows: MarathonSkillSpec[] = [];
  let n = 1;
  for (const phase of [1, 2, 3] as MarathonPhase[]) {
    for (let withinPhaseIndex = 0; withinPhaseIndex < 100; withinPhaseIndex++) {
      const archetypeIdx = Math.floor(withinPhaseIndex / 10);
      const elementIdx = withinPhaseIndex % 10;
      const element = MARATHON_ELEMENTS[elementIdx];
      const archetype = MARATHON_ARCHETYPES[archetypeIdx];
      const elementWord = ELEMENT_WORD[element][phase - 1];
      const archetypeWord = ARCHETYPE_WORD[archetype][phase - 1];
      const name = elementWord + ' ' + archetypeWord;
      const skillId = kebab(elementWord + '-' + archetypeWord);
      const tomeItemId = 'tome_' + snake(elementWord + '-' + archetypeWord);
      const minLevel = minLevelFor(phase, withinPhaseIndex);
      const mechanic = mechanicForPhaseBlock(phase, withinPhaseIndex);
      rows.push({
        n,
        skillId: skillId as SkillId,
        name,
        tomeItemId,
        element,
        archetype,
        phase,
        mechanic,
        minLevel,
        minAttribute: PRIMARY_ATTRIBUTE[element],
        minAttributeValue: attributeValueFor(minLevel),
      });
      n++;
    }
  }
  return rows;
})();

// ─────────────────────────────────────────────────────────────────────────────
// Builder: SkillDefinitionEntry[]
// ─────────────────────────────────────────────────────────────────────────────

function deliveryConfigFor(spec: MarathonSkillSpec): { type: 'projectile' | 'hitscan' | 'area' | 'self' | 'summon'; projectileSpeed?: number; projectileRadius?: number; projectileCount?: number; areaRadius?: number; durationMs?: number } {
  const type = DELIVERY_BY_ARCHETYPE[spec.archetype];
  const config: { type: 'projectile' | 'hitscan' | 'area' | 'self' | 'summon'; projectileSpeed?: number; projectileRadius?: number; projectileCount?: number; areaRadius?: number; durationMs?: number } = { type };
  if (type === 'projectile') {
    config.projectileSpeed = 22;
    config.projectileRadius = 0.6;
    config.projectileCount = 1;
  }
  if (type === 'area') {
    config.areaRadius = RANGE_BY_DELIVERY['area'];
    config.durationMs = spec.archetype === 'trap' ? 5000 : spec.archetype === 'cloud' ? 8000 : 0;
  }
  if (type === 'summon') {
    config.durationMs = spec.archetype === 'swarm' ? 45000 : 30000;
  }
  if (type === 'self') {
    config.durationMs = 6000;
  }
  if (type === 'hitscan') {
    config.projectileRadius = 0.3;
  }
  return config;
}

export const MARATHON_SKILL_DEFINITIONS: readonly SkillDefinitionEntry[] = MARATHON_SPEC.map((spec): SkillDefinitionEntry => {
  const delivery = deliveryConfigFor(spec);
  return {
    id: spec.skillId,
    tags: [spec.element, spec.archetype, delivery.type, spec.mechanic],
    requiredTomeTag: spec.tomeItemId,
    base: {
      castTimeMs: CAST_TIME_BY_ARCHETYPE[spec.archetype],
      manaCost: MANA_BY_ARCHETYPE[spec.archetype],
      cooldownMs: COOLDOWN_BY_ARCHETYPE[spec.archetype],
      damage: damageFor(spec.element, spec.phase),
      range: RANGE_BY_DELIVERY[delivery.type],
    },
    delivery,
    maxLevel: 140,
  };
});

// ─────────────────────────────────────────────────────────────────────────────
// Builder: TOME_TAGS / TOME_TAG_TO_SKILL_ID
// ─────────────────────────────────────────────────────────────────────────────

export const MARATHON_TOME_TAGS: Readonly<Record<string, string>> = Object.fromEntries(
  MARATHON_SPEC.map((spec) => [spec.tomeItemId, spec.tomeItemId]),
) as Readonly<Record<string, string>>;

export const MARATHON_TOME_TAG_TO_SKILL_ID: Readonly<Record<string, SkillId>> = Object.fromEntries(
  MARATHON_SPEC.map((spec) => [spec.tomeItemId, spec.skillId]),
) as Readonly<Record<string, SkillId>>;

// ─────────────────────────────────────────────────────────────────────────────
// Builder: TOME_REQUIREMENTS rows
// ─────────────────────────────────────────────────────────────────────────────

export interface MarathonTomeRequirementRow {
  readonly tomeItemId: string;
  readonly minLevel: number;
  readonly minAttribute: keyof FrontierAttributeAllocation;
  readonly minAttributeValue: number;
}

export const MARATHON_TOME_REQUIREMENTS: readonly MarathonTomeRequirementRow[] = MARATHON_SPEC.map((spec): MarathonTomeRequirementRow => ({
  tomeItemId: spec.tomeItemId,
  minLevel: spec.minLevel,
  minAttribute: spec.minAttribute,
  minAttributeValue: spec.minAttributeValue,
}));

/**
 * The requirements object folded into TomeContracts.TOME_REQUIREMENTS.
 * Keyed by tome item id, matching the existing table's shape.
 */
export function marathonTomeRequirementsObject(): Readonly<Record<string, { minLevel: number; minAttributes?: Readonly<Partial<FrontierAttributeAllocation>> }>> {
  const out: Record<string, { minLevel: number; minAttributes?: Readonly<Partial<FrontierAttributeAllocation>> }> = {};
  for (const row of MARATHON_TOME_REQUIREMENTS) {
    out[row.tomeItemId] = {
      minLevel: row.minLevel,
      minAttributes: { [row.minAttribute]: row.minAttributeValue } as Readonly<Partial<FrontierAttributeAllocation>>,
    };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Builder: EvolutionGraph[]
// ─────────────────────────────────────────────────────────────────────────────

/** Modifier IDs per archetype, one per tier level. */
function archetypeModifierIds(archetype: MarathonArchetype): readonly string[][] {
  const blocker = [
    ['area-radius-multiplier', 'duration-multiplier'],
    ['damage-multiplier', 'cast-while-moving'],
    ['cooldown-multiplier', 'area-radius-multiplier'],
    ['duration-multiplier', 'cast-on-hit'],
    ['damage-multiplier', 'persistent-casting'],
    ['area-radius-multiplier', 'cast-while-moving'],
  ];
  const enclosure = [
    ['area-radius-multiplier', 'duration-multiplier'],
    ['persistent-casting', 'damage-multiplier'],
    ['cooldown-multiplier', 'area-radius-multiplier'],
    ['duration-multiplier', 'cast-on-hit'],
    ['damage-multiplier', 'persistent-casting'],
    ['area-radius-multiplier', 'cast-while-moving'],
  ];
  const trap = [
    ['area-radius-multiplier', 'damage-multiplier'],
    ['cast-on-hit', 'cooldown-multiplier'],
    ['duration-multiplier', 'area-radius-multiplier'],
    ['damage-multiplier', 'cast-on-hit'],
    ['persistent-casting', 'area-radius-multiplier'],
    ['damage-multiplier', 'cooldown-multiplier'],
  ];
  const cloud = [
    ['area-radius-multiplier', 'duration-multiplier'],
    ['persistent-casting', 'damage-multiplier'],
    ['cooldown-multiplier', 'area-radius-multiplier'],
    ['duration-multiplier', 'cast-on-hit'],
    ['damage-multiplier', 'persistent-casting'],
    ['area-radius-multiplier', 'cast-while-moving'],
  ];
  const tether = [
    ['projectile-count', 'projectile-homing'],
    ['damage-multiplier', 'cooldown-multiplier'],
    ['projectile-piercing', 'projectile-count'],
    ['damage-multiplier', 'cast-on-hit'],
    ['projectile-homing', 'duration-multiplier'],
    ['skill-replication', 'damage-multiplier'],
  ];
  const sentry = [
    ['duration-multiplier', 'autonomous-casting'],
    ['damage-multiplier', 'cast-on-hit'],
    ['cooldown-multiplier', 'duration-multiplier'],
    ['damage-multiplier', 'autonomous-casting'],
    ['persistent-casting', 'cast-on-hit'],
    ['duration-multiplier', 'damage-multiplier'],
  ];
  const clone = [
    ['shadow-clone', 'autonomous-casting'],
    ['echo-cast', 'damage-multiplier'],
    ['autonomous-casting', 'cooldown-multiplier'],
    ['shadow-clone', 'echo-cast'],
    ['damage-multiplier', 'autonomous-casting'],
    ['echo-cast', 'skill-replication'],
  ];
  const portal = [
    ['cast-while-moving', 'cooldown-multiplier'],
    ['echo-cast', 'damage-multiplier'],
    ['skill-replication', 'cast-while-moving'],
    ['cooldown-multiplier', 'echo-cast'],
    ['damage-multiplier', 'skill-replication'],
    ['cast-while-moving', 'duration-multiplier'],
  ];
  const seal = [
    ['damage-multiplier', 'duration-multiplier'],
    ['cast-on-hit', 'mana-cost-multiplier'],
    ['cooldown-multiplier', 'damage-multiplier'],
    ['duration-multiplier', 'cast-on-hit'],
    ['mana-cost-multiplier', 'area-radius-multiplier'],
    ['damage-multiplier', 'duration-multiplier'],
  ];
  const swarm = [
    ['projectile-count', 'damage-multiplier'],
    ['skill-replication', 'echo-cast'],
    ['damage-multiplier', 'cooldown-multiplier'],
    ['projectile-count', 'skill-replication'],
    ['echo-cast', 'damage-multiplier'],
    ['projectile-homing', 'damage-multiplier'],
  ];
  switch (archetype) {
    case 'blocker': return blocker;
    case 'enclosure': return enclosure;
    case 'trap': return trap;
    case 'cloud': return cloud;
    case 'tether': return tether;
    case 'sentry': return sentry;
    case 'clone': return clone;
    case 'portal': return portal;
    case 'seal': return seal;
    case 'swarm': return swarm;
  }
}

/**
 * Build an EvolutionGraph for one marathon skill using TIER_LEVELS =
 * [1, 6, 12, 18, 24, 30] as requiredSkillLevels (distributes across all six
 * tier rows). Every node has one prerequisite chain and an exclusive group
 * per tier. Milestones apply pure BuildModifier objects at the same levels.
 */
export const MARATHON_EVOLUTION_GRAPHS: readonly EvolutionGraph[] = MARATHON_SPEC.map((spec): EvolutionGraph => {
  const modsByTier = archetypeModifierIds(spec.archetype);
  const prefix = spec.archetype.charAt(0) + '_' + spec.element.charAt(0);
  const nodes: EvolutionNode[] = [];
  const milestones: EvolutionMilestone[] = [];
  for (let tier = 0; tier < 6; tier++) {
    const level = [1, 6, 12, 18, 24, 30][tier];
    const tierMods = modsByTier[tier];
    const node: EvolutionNode = {
      id: (prefix + '_t' + (tier + 1)) as EvolutionNodeId,
      skillId: spec.skillId,
      requiredSkillLevel: level,
      requiredMastery: tier * 5,
      prerequisites: tier === 0 ? [] : [(prefix + '_t' + tier) as EvolutionNodeId],
      exclusiveGroup: spec.skillId + '_tier' + (tier + 1),
      modifierIds: tierMods,
    };
    nodes.push(node);

    // Build milestone modifiers: damage-multiplier, cooldown-multiplier,
    // duration-multiplier, area-radius-multiplier, cast-while-moving,
    // cast-on-hit — thematic per tier.
    const milestoneMods: BuildModifier[] = [];
    const tMod = tierMods[0];
    if (tMod === 'area-radius-multiplier') {
      milestoneMods.push({ type: 'area-radius-multiplier', value: 1.1 + tier * 0.05 });
    }
    if (tMod === 'damage-multiplier') {
      milestoneMods.push({ type: 'damage-multiplier', value: 1.1 + tier * 0.1 });
    }
    if (tMod === 'duration-multiplier') {
      milestoneMods.push({ type: 'duration-multiplier', value: 1.2 + tier * 0.1 });
    }
    if (tMod === 'cooldown-multiplier') {
      milestoneMods.push({ type: 'cooldown-multiplier', value: 0.9 - tier * 0.03 });
    }
    if (tMod === 'cast-while-moving') {
      milestoneMods.push({ type: 'cast-while-moving' });
    }
    if (tMod === 'cast-on-hit') {
      milestoneMods.push({ type: 'cast-on-hit', chance: 0.15 + tier * 0.05, skillId: spec.skillId });
    }
    if (tMod === 'persistent-casting') {
      milestoneMods.push({ type: 'persistent-casting', manaPerTick: 5 + tier * 2, tickMs: 1000 });
    }
    if (tMod === 'projectile-count') {
      milestoneMods.push({ type: 'projectile-count', amount: 1 + tier });
    }
    if (tMod === 'projectile-homing') {
      milestoneMods.push({ type: 'projectile-homing', strength: 0.5 + tier * 0.1 });
    }
    if (tMod === 'skill-replication') {
      milestoneMods.push({ type: 'skill-replication', replicaCount: 1 + tier, spreadMs: 300 });
    }
    if (tMod === 'autonomous-casting') {
      milestoneMods.push({ type: 'autonomous-casting', skillId: spec.skillId, intervalMs: 2000 });
    }
    if (tMod === 'shadow-clone') {
      milestoneMods.push({ type: 'shadow-clone', cloneCount: 2, cloneLifetimeMs: 30000 });
    }
    if (tMod === 'echo-cast') {
      milestoneMods.push({ type: 'echo-cast', delayMs: 800 + tier * 200, maxEchoes: 1 });
    }
    milestones.push({ level, modifiers: milestoneMods });
  }
  return { skillId: spec.skillId, nodes, milestones };
});

// ─────────────────────────────────────────────────────────────────────────────
// Builder: CatalogItem[]
// ─────────────────────────────────────────────────────────────────────────────

const ELEMENT_COLOR: Readonly<Record<MarathonElement, string>> = {
  fire: '#4a1a1a', frost: '#1a2e4a', nature: '#1a4a1a', shadow: '#2e1a47', holy: '#4a4a1a',
  arcane: '#4a1a4a', void: '#1a1a2e', lightning: '#4a4a1a', blood: '#4a0c0c', earth: '#3a2e1a',
};

const ELEMENT_SYMBOL: Readonly<Record<MarathonElement, string>> = {
  fire: 'FB', frost: 'FR', nature: 'NT', shadow: 'SH', holy: 'HL',
  arcane: 'AR', void: 'VD', lightning: 'LN', blood: 'BL', earth: 'ER',
};

export const MARATHON_ELEMENT_COLOR = ELEMENT_COLOR;
export const MARATHON_ELEMENT_SYMBOL = ELEMENT_SYMBOL;

export const MARATHON_CATALOG_ENTRIES: readonly CatalogItem[] = MARATHON_SPEC.map((spec): CatalogItem => ({
  id: spec.tomeItemId,
  label: 'Tome of ' + spec.name,
  type: 'misc' as ItemCategory,
  gridW: 1,
  gridH: 2,
  maxStack: 1,
  description: 'A bound tome. Grants the right to cast ' + spec.name + '.',
  stats: {},
  color: ELEMENT_COLOR[spec.element],
  symbol: ELEMENT_SYMBOL[spec.element],
}));

// ─────────────────────────────────────────────────────────────────────────────
// Builder: AureliaSkillDefinition[]
// ─────────────────────────────────────────────────────────────────────────────

export const MARATHON_AURELIA_SKILLS: readonly AureliaSkillDefinition[] = MARATHON_SPEC.map((spec): AureliaSkillDefinition => {
  const mods: AureliaSkillDefinition['modifiers'] = {};
  if (spec.element === 'holy') mods.maxHealthBonus = 10;
  if (spec.element === 'void') mods.damageMultiplierBonus = 0.05;
  if (spec.element === 'lightning') mods.agiReloadSpeedBonus = 0.03;
  if (spec.archetype === 'sentry') mods.moveSpeedMultiplier = 1.02;
  return {
    id: spec.skillId,
    name: spec.name,
    description: 'Tome skill: ' + spec.name + ' (' + spec.archetype + ', phase ' + spec.phase + ').',
    price: 0,
    modifiers: mods,
  };
});

// ─────────────────────────────────────────────────────────────────────────────
// Merge helpers (used by skillBuild.ts / TomeContracts.ts / item-catalog.ts / aurelia-economy.ts)
// ─────────────────────────────────────────────────────────────────────────────

export function mergeMarathonIntoSkillBuild(
  existingDefinitions: readonly SkillDefinitionEntry[],
  existingTagToId: Readonly<Record<string, SkillId>>,
  existingGraphs: readonly EvolutionGraph[],
): {
  definitions: readonly SkillDefinitionEntry[];
  tagToId: Readonly<Record<string, SkillId>>;
  graphs: readonly EvolutionGraph[];
} {
  return {
    definitions: [...existingDefinitions, ...MARATHON_SKILL_DEFINITIONS],
    tagToId: Object.assign({}, existingTagToId, MARATHON_TOME_TAG_TO_SKILL_ID),
    graphs: [...existingGraphs, ...MARATHON_EVOLUTION_GRAPHS],
  };
}
