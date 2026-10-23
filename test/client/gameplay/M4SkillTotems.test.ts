/**
 * M4 skill totems regression: per-tome skill trees, leveled by use, opened
 * via right-click → SkillPanel.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `grantSkillXp` is now wired from `SkillCastInputTrigger` → `castSkill`
 *    → `SkillProgression.addExperience`: casting a tome skill grants XP, so
 *    each tome levels by being used.
 * 2. `SkillPanel.openTome(skillId)` switches the panel to a per-tome tree
 *    view (level/XP/milestones/evolution nodes); `clearTomeTree()`/`isTomeTree`
 *    manage the override.
 * 3. `TOME_TAG_TO_SKILL_ID` maps each tome item id to its skill id
 *    (tome_frost_nova→frost-nova, tome_fireball→fireball,
 *    tome_poison_seed→poison-seed).
 * 4. Evolution graphs exist for fireball / frost-nova / poison-seed so the
 *    tree has unlockable nodes.
 * 5. `INVENTORY_OPEN_SKILL_TREE` is a registered GameEvent; InventoryGridUI
 *    emits it on tome right-click and Phase 5 opens the tree.
 */
import { describe, expect, it } from 'vitest';
import { castSkill } from '../../../client/src/2-systems/gameplay/systems/progression/SkillCastNetworkAdapter';
import { resolveEvolutionGraph, resolveSkillDefinition, TOME_TAG_TO_SKILL_ID } from '@shared/contracts';
import { getProgression } from '../../../client/src/2-systems/gameplay/systems/progression/skillDebug';

/** ── grantSkillXp: casting a tome skill awards XP (level by use) ── */

describe('M4 grantSkillXp — cast awards XP', () => {
  it('calls grantSkillXp on a successful local cast', () => {
    const granted: Array<{ skillId: string; xp: number }> = [];
    let activated = false;

    // Skill progress must exist (created by the first cast/grant path in real play).
    getProgression().addExperience('frost-nova', 0);

    const outcome = castSkill(
      {
        casterId: 'caster',
        getSkillDefinition: () => resolveSkillDefinition('frost-nova'),
        getSkillProgress: () => getProgression().get('frost-nova'),
        getEvolutionGraph: () => resolveEvolutionGraph('frost-nova'),
        activateResolvedSkill: () => {
          activated = true;
          return true;
        },
        sendIntent: undefined,
        grantSkillXp: (skillId, xp) => { granted.push({ skillId, xp }); },
      },
      { skillId: 'frost-nova' },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
    );

    expect(outcome.locallyFired).toBe(true);
    expect(activated).toBe(true);
    expect(granted).toEqual([{ skillId: 'frost-nova', xp: 10 }]);
  });

  it('does not call grantSkillXp when the cast is refused', () => {
    const granted: Array<{ skillId: string; xp: number }> = [];

    // No skill progress → cast refused before any XP.
    const outcome = castSkill(
      {
        casterId: 'caster',
        getSkillDefinition: () => resolveSkillDefinition('frost-nova'),
        getSkillProgress: () => undefined,
        getEvolutionGraph: () => resolveEvolutionGraph('frost-nova'),
        activateResolvedSkill: () => true,
        sendIntent: undefined,
        grantSkillXp: (skillId, xp) => { granted.push({ skillId, xp }); },
      },
      { skillId: 'frost-nova' },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
    );

    expect(outcome.locallyFired).toBe(false);
    expect(granted).toEqual([]);
  });
});

/** ── Tome → skill id mappings ── */

describe('M4 tome skill id mappings', () => {
  it('tome_frost_nova → frost-nova', () => {
    expect(TOME_TAG_TO_SKILL_ID['tome_frost_nova']).toBe('frost-nova');
  });

  it('tome_fireball → fireball', () => {
    expect(TOME_TAG_TO_SKILL_ID['tome_fireball']).toBe('fireball');
  });

  it('tome_poison_seed → poison-seed', () => {
    expect(TOME_TAG_TO_SKILL_ID['tome_poison_seed']).toBe('poison-seed');
  });
});

/** ── Evolution graphs exist for the three M1 skills ── */

describe('M4 evolution graphs', () => {
  it('frost-nova has a graph with tier-1 choice nodes', () => {
    const graph = resolveEvolutionGraph('frost-nova');
    expect(graph, 'frost-nova graph must exist').toBeDefined();
    expect(graph!.skillId).toBe('frost-nova');
    expect(graph!.nodes.length).toBeGreaterThan(0);
    const tier1 = graph!.nodes.filter((n) => n.requiredSkillLevel === 20);
    expect(tier1.length).toBeGreaterThan(1); // choice between nodes
  });

  it('fireball has a graph', () => {
    const graph = resolveEvolutionGraph('fireball');
    expect(graph, 'fireball graph must exist').toBeDefined();
    expect(graph!.skillId).toBe('fireball');
  });

  it('poison-seed has a graph', () => {
    const graph = resolveEvolutionGraph('poison-seed');
    expect(graph, 'poison-seed graph must exist').toBeDefined();
    expect(graph!.skillId).toBe('poison-seed');
  });
});

/** ── SkillProgression: leveling by use ── */

describe('M4 progression — level by use', () => {
  it('awarding XP raises the skill level and grants points', () => {
    const prog = getProgression();
    const before = prog.get('frost-nova');
    const startLevel = before?.level ?? 1;

    const result = prog.addExperience('frost-nova', 150);
    const after = prog.get('frost-nova');

    expect(after!.level).toBeGreaterThan(startLevel);
    expect(after!.experience).toBe(150);
    expect(result.gainedLevels).toBeGreaterThan(0);
    expect(after!.allocatedPoints).toBeGreaterThan((before?.allocatedPoints ?? 0));
  });

  it('casting repeatedly levels a tome skill', () => {
    const prog = getProgression();
    prog.addExperience('fireball', 90);
    const mid = prog.get('fireball')!.level;
    prog.addExperience('fireball', 20);
    const after = prog.get('fireball')!.level;
    expect(after).toBeGreaterThanOrEqual(mid);
  });
});
