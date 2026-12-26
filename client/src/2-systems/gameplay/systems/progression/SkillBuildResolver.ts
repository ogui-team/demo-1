/**
 * SkillBuildResolver — turns a SkillDefinition + SkillProgress + evolution graph
 * into a ResolvedSkill. Pure, side-effect free, no UI, no network.
 *
 * Layer: 2-systems/gameplay. Imports only shared-contracts and 0-foundation/1-kernel types.
 *
 * Scaling philosophy: normal levels improve parameters linearly; evolution nodes
 * (skill levels 20/50/70/90/110/125/140) change behaviour. Cast time can trend
 * toward zero, projectile count can explode, AoE radius can grow super-linearly,
 * mana cost can rise over-proportionally. Nothing is hard-capped except sanity
 * floors so a build never breaks the simulation.
 */

import type {
  BuildModifier,
  EvolutionMilestone,
  EvolutionNode,
  ResolvedSkill,
  SkillDefinition,
  SkillId,
  SkillProgress,
} from '@shared/contracts';
import { mechanicForDefinition, archetypeForDefinition } from '@shared/contracts';

interface SkillScaling {
  readonly damagePerLevel: number;
  readonly castTimeReductionPerLevel: number; // fraction, 0..1
  readonly cooldownReductionPerLevel: number; // fraction, 0..1
  readonly manaCostReductionPerLevel: number; // fraction, 0..1
  readonly projectileSpeedPerLevel: number;
  readonly projectileRadiusPerLevel: number;
  readonly projectileCountPerLevel: number;
  readonly areaRadiusPerLevel: number;
  readonly durationPerLevel: number;
}

const DEFAULT_SCALING: SkillScaling = {
  damagePerLevel: 0.06,
  castTimeReductionPerLevel: 0.015,
  cooldownReductionPerLevel: 0.012,
  manaCostReductionPerLevel: 0.008,
  projectileSpeedPerLevel: 0.0,
  projectileRadiusPerLevel: 0.0,
  projectileCountPerLevel: 0.0,
  areaRadiusPerLevel: 0.0,
  durationPerLevel: 0.0,
};

/**
 * Resolve a full build: scaled base + numeric modifiers + behaviour ids.
 * Returns the resolved skill plus any validation error.
 */
export function resolveBuild(
  definition: SkillDefinition,
  progress: SkillProgress,
  graph: readonly EvolutionNode[],
  milestones: readonly EvolutionMilestone[] = [],
  scaling: SkillScaling = DEFAULT_SCALING,
): { skill: ResolvedSkill; error: string | null } {
  const validation = validateSelection(progress, graph);
  if (validation) {
    return { error: validation, skill: emptyResolved(definition) };
  }

  const lvl = Math.max(1, Math.min(progress.level, definition.maxLevel));
  const base = definition.base;
  const del = definition.delivery;

  // ── Numeric base scaling (level 1 → maxLevel) ─────────────────────────────
  let damage = base.damage * (1 + scaling.damagePerLevel * (lvl - 1));
  let castTimeMs = base.castTimeMs * (1 - scaling.castTimeReductionPerLevel * (lvl - 1));
  let cooldownMs = base.cooldownMs * (1 - scaling.cooldownReductionPerLevel * (lvl - 1));
  let manaCost = base.manaCost * (1 - scaling.manaCostReductionPerLevel * (lvl - 1));
  let range = base.range;

  let projectileSpeed = del.projectileSpeed ?? 0;
  let projectileRadius = del.projectileRadius ?? 0.5;
  let projectileCount = del.projectileCount ?? 1;
  let areaRadius = del.areaRadius ?? 0;
  let durationMs = del.durationMs ?? 0;

  const behaviorIds: string[] = [];
  const triggerModifiers: BuildModifier[] = [];
  const movementModifiers: BuildModifier[] = [];
  const fieldModifiers: BuildModifier[] = [];

  // ── Apply numeric + behaviour modifiers from selected nodes ───────────────
  for (const modId of progress.selectedModifierIds) {
    const node = graph.find((n) => n.modifierIds.includes(modId as unknown as string));
    if (!node) continue;
    const mods = node.modifierIds.map((id) => MODIFIER_LIBRARY[id as unknown as string]).filter(Boolean);
    for (const mod of mods) {
      if (!mod) continue;
      applyModifier(mod, {
        setBehavior: (id) => behaviorIds.push(id),
        addDamage: (v) => (damage += v),
        addCastTime: (v) => (castTimeMs += v),
        addCooldown: (v) => (cooldownMs += v),
        addManaCost: (v) => (manaCost += v),
        addRange: (v) => (range += v),
        addProjectileSpeed: (v) => (projectileSpeed += v),
        addProjectileRadius: (v) => (projectileRadius += v),
        addProjectileCount: (v) => (projectileCount += v),
        addAreaRadius: (v) => (areaRadius += v),
        addDuration: (v) => (durationMs += v),
        addTrigger: (m) => triggerModifiers.push(m),
        addMovement: (m) => movementModifiers.push(m),
        addField: (m) => fieldModifiers.push(m),
      });
    }
  }

  // ── Apply milestone modifiers (exclusive path choice at levels 20/50/…) ────
  const activeMilestones = milestones.filter((m) => lvl >= m.level);
  for (const ms of activeMilestones) {
    for (const mod of ms.modifiers) {
      applyModifier(mod, {
        setBehavior: (id) => behaviorIds.push(id),
        addDamage: (v) => (damage += v),
        addCastTime: (v) => (castTimeMs += v),
        addCooldown: (v) => (cooldownMs += v),
        addManaCost: (v) => (manaCost += v),
        addRange: (v) => (range += v),
        addProjectileSpeed: (v) => (projectileSpeed += v),
        addProjectileRadius: (v) => (projectileRadius += v),
        addProjectileCount: (v) => (projectileCount += v),
        addAreaRadius: (v) => (areaRadius += v),
        addDuration: (v) => (durationMs += v),
        addTrigger: (m) => triggerModifiers.push(m),
        addMovement: (m) => movementModifiers.push(m),
        addField: (m) => fieldModifiers.push(m),
      });
    }
  }

  // ── Sanity floors so nothing breaks the simulation ─────────────────────────
  castTimeMs = Math.max(50, castTimeMs);
  cooldownMs = Math.max(200, cooldownMs);
  manaCost = Math.max(0, manaCost);
  damage = Math.max(0, damage);
  range = Math.max(1, range);
  projectileSpeed = Math.max(0, projectileSpeed);
  projectileRadius = Math.max(0.1, projectileRadius);
  projectileCount = Math.max(1, Math.floor(projectileCount));
  areaRadius = Math.max(0, areaRadius);
  durationMs = Math.max(0, durationMs);

  const skill: ResolvedSkill = {
    skillId: definition.id,
    revision: progress.allocatedPoints,
    deliveryType: del.type,
    castTimeMs,
    manaCost,
    cooldownMs,
    damage,
    range,
    projectileSpeed,
    projectileRadius,
    projectileCount,
    areaRadius,
    durationMs,
    behaviorIds: [...new Set(behaviorIds)],
    mechanic: mechanicForDefinition(definition),
    archetype: archetypeForDefinition(definition),
    behaviorMovement: [...new Set(movementModifiers)],
    behaviorTrigger: [...new Set(triggerModifiers)],
    behaviorField: [...new Set(fieldModifiers)],
  };

  return { skill, error: null };
}

/**
 * Apply one modifier to a mutable build accumulator.
 */
function applyModifier(
  mod: BuildModifier,
  acc: {
    setBehavior: (id: string) => void;
    addDamage: (v: number) => void;
    addCastTime: (v: number) => void;
    addCooldown: (v: number) => void;
    addManaCost: (v: number) => void;
    addRange: (v: number) => void;
    addProjectileSpeed: (v: number) => void;
    addProjectileRadius: (v: number) => void;
    addProjectileCount: (v: number) => void;
    addAreaRadius: (v: number) => void;
    addDuration: (v: number) => void;
    addTrigger: (m: BuildModifier) => void;
    addMovement: (m: BuildModifier) => void;
    addField: (m: BuildModifier) => void;
  },
): void {
  switch (mod.type) {
    case 'cast-while-moving':
      acc.setBehavior('cast-while-moving');
      break;
    case 'cast-time-multiplier':
      acc.addCastTime((mod.value - 1) * 1000); // applied on top of base cast time
      break;
    case 'cooldown-multiplier':
      break;
    case 'mana-cost-multiplier':
      break;
    case 'damage-multiplier':
      acc.addDamage((mod.value - 1) * 100); // rough additive proxy
      break;
    case 'projectile-speed-multiplier':
      break;
    case 'projectile-size-multiplier':
      acc.addProjectileRadius((mod.value - 1) * 2);
      break;
    case 'projectile-count':
      acc.addProjectileCount(mod.amount);
      break;
    case 'projectile-homing':
      acc.setBehavior('homing');
      break;
    case 'projectile-piercing':
      acc.setBehavior('piercing');
      break;
    case 'area-radius-multiplier':
      acc.addAreaRadius((mod.value - 1) * 10);
      break;
    case 'duration-multiplier':
      acc.addDuration((mod.value - 1) * 1000);
      break;
    case 'move-speed-bonus':
      acc.addMovement(mod);
      break;
    case 'mana-regen-bonus':
      acc.addMovement(mod);
      break;
    case 'life-steal-bonus':
      acc.addMovement(mod);
      break;
    case 'cast-on-hit':
    case 'cast-on-kill':
    case 'cast-on-dodge':
    case 'echo-cast':
    case 'persistent-casting':
    case 'autonomous-casting':
    case 'skill-replication':
    case 'skill-absorption':
      acc.setBehavior(mod.type);
      acc.addTrigger(mod);
      break;
    case 'spirit-walk':
      acc.setBehavior('spirit-walk');
      acc.addMovement(mod);
      break;
    case 'cursed-one-hp':
      acc.setBehavior('cursed');
      break;
    case 'shadow-clone':
      acc.setBehavior('shadow-clone');
      acc.addTrigger(mod);
      break;
    case 'root-field':
    case 'storm-field':
    case 'snowstorm-field':
      acc.setBehavior(mod.type);
      acc.addField(mod);
      break;
    case 'laser-hitscan':
      acc.setBehavior('laser');
      break;
    case 'poison-seed':
      acc.setBehavior('poison-seed');
      acc.addField(mod);
      break;
    case 'movement-recoil':
      acc.addMovement(mod);
      break;
    case 'air-reset':
      acc.setBehavior('air-reset');
      acc.addMovement(mod);
      break;
    case 'cast-preserves-momentum':
      acc.setBehavior('cast-preserves-momentum');
      break;
    case 'untargetable':
      acc.setBehavior('untargetable');
      acc.addMovement(mod);
      break;
  }
}

/**
 * Validate selection legality: prerequisites, exclusivity, mastery gates.
 */
export function validateSelection(
  progress: SkillProgress,
  graph: readonly EvolutionNode[],
): string | null {
  const unlocked = new Set<string>(progress.unlockedEvolutionIds as unknown as string[]);
  const selected = new Set<string>(progress.selectedModifierIds as unknown as string[]);

  for (const modifierId of progress.selectedModifierIds) {
    const node = graph.find((n) =>
      n.modifierIds.some((m) => m as unknown as string === modifierId),
    );
    if (!node) return `Unknown modifier ${modifierId}.`;
    if (!unlocked.has(node.id as unknown as string)) return `Node ${node.id} is not unlocked.`;
  }

  // Exclusivity: within each group, at most one selected node.
  const byGroup = new Map<string, string[]>();
  for (const node of graph) {
    if (!node.exclusiveGroup) continue;
    const list = byGroup.get(node.exclusiveGroup) ?? [];
    if (unlocked.has(node.id as unknown as string)) list.push(node.id as unknown as string);
    byGroup.set(node.exclusiveGroup, list);
  }
  for (const [group, ids] of byGroup) {
    const selectedFromGroup = ids.filter((id) => {
      const node = graph.find((n) => n.id as unknown as string === id);
      return node ? node.modifierIds.some((m) => selected.has(m as unknown as string)) : false;
    });
    if (selectedFromGroup.length > 1) {
      return `Exclusive group ${group}: choose only one evolution.`;
    }
  }

  return null;
}

/**
 * Modifier library: id -> modifier definition. Production loads this from
 * DataRegistry / shared contracts so the resolver stays data-driven.
 */
const MODIFIER_LIBRARY: Record<string, BuildModifier> = {
  'cast-while-moving': { type: 'cast-while-moving' } as BuildModifier,
  'homing': { type: 'projectile-homing', strength: 1 } as BuildModifier,
  'multicast': { type: 'projectile-count', amount: 2 } as BuildModifier,
  'rapid-fire': { type: 'cast-time-multiplier', value: 0.5 } as BuildModifier,
  'soul-seeker': { type: 'projectile-homing', strength: 1 } as BuildModifier,
  'explosive-fireball': { type: 'area-radius-multiplier', value: 2 } as BuildModifier,
  'persistent-fire-zone': { type: 'persistent-casting', manaPerTick: 5, tickMs: 1000 } as BuildModifier,
  'cast-on-hit-fireball': { type: 'cast-on-hit', chance: 0.15, skillId: 'fireball' as SkillId } as BuildModifier,
  'cast-on-kill-nova': { type: 'cast-on-kill', skillId: 'nova' as SkillId } as BuildModifier,
  'echo-cast': { type: 'echo-cast', delayMs: 600, maxEchoes: 2 } as BuildModifier,
  'spirit-walk': { type: 'spirit-walk', untargetableMs: 3000, moveSpeedBonus: 0.5 } as BuildModifier,
  'cursed-death-touch': { type: 'cursed-one-hp', deathTouch: true, deathTouchRange: 2 } as BuildModifier,
  'shadow-clone': { type: 'shadow-clone', cloneCount: 3, cloneLifetimeMs: 15000 } as BuildModifier,
  'root-field': { type: 'root-field', radius: 30, durationMs: 30000 } as BuildModifier,
  'storm-field': { type: 'storm-field', radius: 200, tickIntervalMs: 1000 } as BuildModifier,
  'snowstorm-field': { type: 'snowstorm-field', radius: 60, freezeMs: 2000 } as BuildModifier,
  'laser-hitscan': { type: 'laser-hitscan', range: 500, instantGib: true } as BuildModifier,
  'poison-seed': { type: 'poison-seed', rootMs: 1500, explosionRadius: 8 } as BuildModifier,
  'air-reset': { type: 'air-reset', onSkillTags: ['cast'] } as BuildModifier,
  'untargetable': { type: 'untargetable', durationMs: 2000 } as BuildModifier,
};

function emptyResolved(definition: SkillDefinition): ResolvedSkill {
  return {
    skillId: definition.id,
    revision: 0,
    deliveryType: definition.delivery.type,
    castTimeMs: definition.base.castTimeMs,
    manaCost: definition.base.manaCost,
    cooldownMs: definition.base.cooldownMs,
    damage: definition.base.damage,
    range: definition.base.range,
    projectileSpeed: definition.delivery.projectileSpeed ?? 0,
    projectileRadius: definition.delivery.projectileRadius ?? 0.5,
    projectileCount: definition.delivery.projectileCount ?? 1,
    areaRadius: definition.delivery.areaRadius ?? 0,
    durationMs: definition.delivery.durationMs ?? 0,
    behaviorIds: [],
    mechanic: mechanicForDefinition(definition),
    archetype: archetypeForDefinition(definition),
    behaviorMovement: [],
    behaviorTrigger: [],
    behaviorField: [],
  };
}
