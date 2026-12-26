/**
 * SkillMechanic.contract.test.ts
 *
 * B1 regression guard for the behavior-layer contract:
 * - `mechanicForDefinition` extracts the mechanic tag from definition tags and
 *   agrees with the marathon spec for all 300 skills.
 * - `archetypeForDefinition` extracts the archetype tag.
 * - `resolveBuild` (tested only through the shared contracts it depends on)
 *   carries mechanic / archetype / movement / trigger / field payloads through
 *   onto the ResolvedSkill (previously dropped).
 *
 * Mutation check: the data functions fire on correct code; removing the
 * `mechanic:` assignment from resolveBuild or the `mechanicForDefinition` call
 * from the resolver must make these tests fail.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  archetypeForDefinition,
  mechanicForDefinition,
  resolveEvolutionGraph,
  resolveSkillDefinition,
  SKILL_DEFINITIONS,
  SKILL_MECHANIC_TAGS,
  type SkillProgress,
} from '../../../packages/shared-contracts/src/gameplay/skillBuild';
import { MARATHON_SPEC } from '../../../packages/shared-contracts/src/gameplay/tome-marathon';
import { resolveBuild } from '../../../client/src/2-systems/gameplay/systems/progression/SkillBuildResolver';

describe('mechanicForDefinition / archetypeForDefinition', () => {
  it('accepts exactly the seven mechanic tags', () => {
    expect([...SKILL_MECHANIC_TAGS].sort()).toEqual([
      'chain-trigger',
      'foundation',
      'linked-nodes',
      'mega-construct',
      'moving-spawn',
      'terrain-shift',
      'two-stage',
    ]);
  });

  it('returns null for a definition without mechanic or archetype tags', () => {
    const fireball = resolveSkillDefinition('fireball' as never);
    expect(fireball).not.toBeNull();
    // Authored skills carry element + delivery tags only — neither is a
    // mechanic nor an archetype, so both extractors must answer null.
    expect(mechanicForDefinition(fireball!)).toBeNull();
    expect(archetypeForDefinition(fireball!)).toBeNull();
  });

  it('extracts exactly the mechanic + archetype the marathon spec authored, for all 300 skills', () => {
    for (const spec of MARATHON_SPEC) {
      const def = resolveSkillDefinition(spec.skillId);
      expect(def, `definition for ${spec.skillId}`).not.toBeNull();
      expect(mechanicForDefinition(def!), `mechanic for ${spec.skillId}`).toBe(spec.mechanic);
      expect(archetypeForDefinition(def!), `archetype for ${spec.skillId}`).toBe(spec.archetype);
    }
  });
});

describe('marathon skill definitions have mechanic tags', () => {
  it('every marathon skill carries a mechanic that mechanicForDefinition recognizes', () => {
    for (const spec of MARATHON_SPEC) {
      const def = resolveSkillDefinition(spec.skillId);
      expect(def, `definition for ${spec.skillId}`).not.toBeNull();
      const tags: readonly string[] = def!.tags;
      const found = tags.filter((t) => SKILL_MECHANIC_TAGS.includes(t as never));
      expect(found.length, `mechanic tags for ${spec.skillId}`).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('resolveBuild mechanic + archetype pass-through', () => {
  const progress = (skillId: string): SkillProgress => ({
    skillId: skillId as never,
    level: 1,
    experience: 0,
    mastery: 0,
    allocatedPoints: 0,
    unlockedEvolutionIds: [],
    selectedModifierIds: [],
  });

  it('sets mechanic and archetype on every marathon skill build (data path)', () => {
    for (const spec of MARATHON_SPEC) {
      const def = resolveSkillDefinition(spec.skillId);
      expect(def, `definition for ${spec.skillId}`).not.toBeNull();
      const graph = resolveEvolutionGraph(spec.skillId);
      expect(graph, `evolution graph for ${spec.skillId}`).not.toBeNull();
      const { skill, error } = resolveBuild(def!, progress(String(spec.skillId)), graph!.nodes);
      expect(error).toBeNull();
      expect(skill.mechanic, `mechanic for ${spec.skillId}`).toBe(spec.mechanic);
      expect(skill.archetype, `archetype for ${spec.skillId}`).toBe(spec.archetype);
    }
  });

  it('defaults behavior payloads to empty on a plain build with no selected nodes', () => {
    const fireball = resolveSkillDefinition('fireball' as never);
    expect(fireball).not.toBeNull();
    const { skill } = resolveBuild(fireball!, progress('fireball'), []);
    expect(skill.behaviorMovement).toEqual([]);
    expect(skill.behaviorTrigger).toEqual([]);
    expect(skill.behaviorField).toEqual([]);
    expect(skill.mechanic).toBeNull();
    expect(skill.archetype).toBeNull();
  });

  it('carries behaviorMovement from a node that sets spirit-walk', () => {
    // The SKILL_DEFINITIONS includes 'spirit-walk' with a node setting it.
    const swDef = SKILL_DEFINITIONS.find((d) => String(d.id) === 'spirit-walk');
    expect(swDef, 'spirit-walk in SKILL_DEFINITIONS').toBeDefined();
    if (!swDef) return;
    const graph = resolveEvolutionGraph(swDef.id);
    expect(graph, 'spirit-walk evolution graph exists').not.toBeNull();
    if (!graph) return;
    // Find a node that contains 'spirit-walk' in its modifierIds
    const node = graph.nodes.find((n) =>
      n.modifierIds.some((m) => String(m).includes('spirit-walk')),
    );
    if (!node) return;
    const prog: SkillProgress = {
      ...progress(String(swDef.id)),
      level: Math.max(node.requiredSkillLevel, 1),
      unlockedEvolutionIds: [node.id],
      selectedModifierIds: [...node.modifierIds],
    };
    const { skill, error } = resolveBuild(swDef, prog, graph.nodes);
    expect(error).toBeNull();
    expect(skill.behaviorIds).toContain('spirit-walk');
    expect(skill.behaviorMovement?.some((m) => m.type === 'spirit-walk')).toBe(true);
  });
});
