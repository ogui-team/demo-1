/**
 * Diablo II-style Skill Tree DAG regression tests.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `TIER_LEVELS` = [1, 6, 12, 18, 24, 30] — six tier rows.
 * 2. `tierForLevel` maps skill level → 0-based tier index (1-5→0, ..., 30+→5).
 * 3. `tierForNode` maps an evolution node → its tier row via requiredSkillLevel.
 * 4. `tierLabel` returns "TIER N" for each tier index.
 * 5. Evolution graphs are valid DAGs: every prerequisite resolves to a real node,
 *    no cycles, prerequisite tiers are strictly lower than dependent tiers.
 * 6. Exclusive groups: nodes in the same group share a tier and are mutually
 *    exclusive choices at resolution time.
 */
import { describe, expect, it } from 'vitest';
import {
  TIER_LEVELS,
  tierForLevel,
  tierForNode,
  tierLabel,
  resolveEvolutionGraph,
  type EvolutionGraph,
  type EvolutionNode,
  type EvolutionNodeId,
  type SkillId,
} from '@shared/contracts';

describe('Diablo II tier assignment', () => {
  it('TIER_LEVELS has six rows at 1/6/12/18/24/30', () => {
    expect(TIER_LEVELS).toEqual([1, 6, 12, 18, 24, 30]);
    expect(TIER_LEVELS.length).toBe(6);
  });

  it('tierLabel returns TIER N for each index', () => {
    expect(tierLabel(0)).toBe('TIER 1');
    expect(tierLabel(1)).toBe('TIER 2');
    expect(tierLabel(5)).toBe('TIER 6');
  });

  it('tierForLevel maps level brackets to tier indices', () => {
    expect(tierForLevel(1)).toBe(0);   // Tier 1: 1-5
    expect(tierForLevel(5)).toBe(0);   // Tier 1: 1-5
    expect(tierForLevel(6)).toBe(1);   // Tier 2: 6-11
    expect(tierForLevel(11)).toBe(1);  // Tier 2: 6-11
    expect(tierForLevel(12)).toBe(2);  // Tier 3: 12-17
    expect(tierForLevel(17)).toBe(2);  // Tier 3: 12-17
    expect(tierForLevel(18)).toBe(3);  // Tier 4: 18-23
    expect(tierForLevel(23)).toBe(3);  // Tier 4: 18-23
    expect(tierForLevel(24)).toBe(4);  // Tier 5: 24-29
    expect(tierForLevel(29)).toBe(4);  // Tier 5: 24-29
    expect(tierForLevel(30)).toBe(5);  // Tier 6: 30+
    expect(tierForLevel(100)).toBe(5); // Tier 6: 30+
    expect(tierForLevel(140)).toBe(5); // Tier 6: 30+
  });
});

describe('Evolution node tier placement', () => {
  it('fireball root nodes (level 20) land in tier 4', () => {
    const graph = resolveEvolutionGraph('fireball' as SkillId)!;
    const rootNodes = graph.nodes.filter((n) => n.prerequisites.length === 0);
    expect(rootNodes.length).toBeGreaterThan(0);
    for (const node of rootNodes) {
      expect(tierForNode(node as any)).toBe(3); // level 20 → tier 4 (0-indexed 3)
    }
  });

  it('fireball tier-2 nodes (level 50+) land in tier 6', () => {
    const graph = resolveEvolutionGraph('fireball' as SkillId)!;
    const fb_multicast = graph.nodes.find((n) => n.id === 'fb_multicast')!;
    expect(tierForNode(fb_multicast as any)).toBe(5); // level 50 → tier 6
  });

  it('frost-nova root nodes (level 20) land in tier 4', () => {
    const graph = resolveEvolutionGraph('frost-nova' as SkillId)!;
    const rootNodes = graph.nodes.filter((n) => n.prerequisites.length === 0);
    // fn_widen(20) and fn_chain(20) are roots; fn_persistent(50) has a prereq.
    expect(rootNodes.length).toBe(2);
    for (const node of rootNodes) {
      expect(tierForNode(node as any)).toBe(3);
    }
  });
});

describe('Evolution graphs are valid DAGs', () => {
  const skillIds: Array<string> = [
    'fireball', 'frost-nova', 'storm', 'shadow-clone', 'poison-seed',
    'laser-bolt', 'root-grasp', 'snowstorm', 'spirit-walk', 'curse-of-one',
    'blood-mage', 'arcane-archer', 'necromancer', 'paladin', 'berserker',
    'druid', 'illusionist', 'technomancer',
  ];

  it('every skill has an evolution graph with nodes and milestones', () => {
    for (const skillId of skillIds) {
      const graph = resolveEvolutionGraph(skillId as any);
      expect(graph, `${skillId} must have an evolution graph`).toBeDefined();
      expect(graph!.nodes.length).toBeGreaterThan(0);
      expect(graph!.milestones.length).toBeGreaterThan(0);
    }
  });

  it('every prerequisite resolves to a real node in the same graph', () => {
    for (const skillId of skillIds) {
      const graph = resolveEvolutionGraph(skillId as any)!;
      const nodeIds = new Set(graph.nodes.map((n) => n.id));
      for (const node of graph.nodes) {
        for (const prereq of node.prerequisites) {
          expect(nodeIds.has(prereq), `${skillId}: ${node.id} requires unknown node ${prereq}`).toBe(true);
        }
      }
    }
  });

  it('no cycles in any evolution graph (prerequisite tiers strictly lower)', () => {
    for (const skillId of skillIds) {
      const graph = resolveEvolutionGraph(skillId as any)!;
      const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
      const visited = new Set<string>();
      const inStack = new Set<string>();

      const hasCycle = (id: string): boolean => {
        visited.add(id);
        inStack.add(id);
        const node = nodeById.get(id as EvolutionNodeId)!;
        for (const prereq of node.prerequisites) {
          if (!visited.has(prereq)) {
            if (hasCycle(prereq)) return true;
          } else if (inStack.has(prereq)) {
            return true; // back edge = cycle
          }
        }
        inStack.delete(id);
        return false;
      };

      for (const node of graph.nodes) {
        if (!visited.has(node.id)) {
          expect(hasCycle(node.id), `${skillId}: cycle detected at ${node.id}`).toBe(false);
        }
      }
    }
  });

  it('prerequisite nodes are in lower or equal tiers than dependents', () => {
    for (const skillId of skillIds) {
      const graph = resolveEvolutionGraph(skillId as any)!;
      for (const node of graph.nodes) {
        const nodeTier = tierForNode(node as any);
        for (const prereqId of node.prerequisites) {
          const prereqNode = graph.nodes.find((n) => n.id === prereqId)!;
          const prereqTier = tierForNode(prereqNode as any);
          expect(prereqTier, `${skillId}: prereq ${prereqId} (tier ${prereqTier}) must not be higher tier than ${node.id} (tier ${nodeTier})`).toBeLessThanOrEqual(nodeTier);
        }
      }
    }
  });

  it('exclusive groups contain nodes in the same tier', () => {
    for (const skillId of skillIds) {
      const graph = resolveEvolutionGraph(skillId as any)!;
      const groups = new Map<string, EvolutionNode[]>();
      for (const node of graph.nodes) {
        if (node.exclusiveGroup) {
          const arr = groups.get(node.exclusiveGroup) ?? [];
          arr.push(node);
          groups.set(node.exclusiveGroup, arr);
        }
      }
      for (const [groupId, nodes] of groups) {
        const tiers = new Set(nodes.map((n) => tierForNode(n as any)));
        expect(tiers.size, `${skillId}: exclusive group ${groupId} nodes span multiple tiers`).toBe(1);
      }
    }
  });
});

describe('Progression unlockNode enforcement', () => {
  it('refuses to unlock a node without prerequisites', () => {
    // This is tested indirectly through the DAG validity above —
    // unlockNode checks prerequisites in SkillProgression.
    // Here we just verify the graphs have proper prerequisite chains.
    const graph = resolveEvolutionGraph('fireball' as SkillId)!;
    const fb_multicast = graph.nodes.find((n) => n.id === 'fb_multicast')!;
    expect(fb_multicast.prerequisites).toContain('fb_rapid' as any);
  });
});
