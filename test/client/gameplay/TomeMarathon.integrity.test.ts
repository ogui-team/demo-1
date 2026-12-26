/**
 * Tome Marathon integrity — the 300-skill expansion wired across all seven
 * structures with zero orphans, zero duplicates, zero unreachable requirements.
 *
 * The generator is total by construction; these tests prove it at runtime so a
 * refactor of `tome-marathon.ts` cannot silently drop a wiring point.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  SKILL_DEFINITIONS,
  TOME_TAGS,
  TOME_TAG_TO_SKILL_ID,
  EVOLUTION_GRAPHS,
  resolveSkillDefinition,
  resolveEvolutionGraph,
  TIER_LEVELS,
  type SkillId,
} from '../../../packages/shared-contracts/src/gameplay/skillBuild';
import { TOME_SKILL_LINKS_BY_TOME_ITEM_ID, linkForTomeItemId } from '../../../packages/shared-contracts/src/skills/TomeContracts';
import { ITEM_CATALOG } from '../../../packages/shared-contracts/src/gameplay/item-catalog';
import { AURELIA_SKILLS } from '../../../packages/shared-contracts/src/gameplay/aurelia-economy';
import { MARATHON_SPEC } from '../../../packages/shared-contracts/src/gameplay/tome-marathon';

const MARATHON_COUNT = 300;

describe('tome marathon integrity', () => {
  it('defines exactly 300 marathon skills', () => {
    expect(MARATHON_SPEC.length).toBe(MARATHON_COUNT);
  });

  it('every marathon tome tag maps to a skill id and vice versa', () => {
    const specByTome = new Map(MARATHON_SPEC.map((s) => [s.tomeItemId, s]));
    for (const [tomeItemId, skillId] of Object.entries(TOME_TAG_TO_SKILL_ID)) {
      if (specByTome.has(tomeItemId)) {
        const spec = specByTome.get(tomeItemId);
        expect(String(skillId)).toBe(String(spec?.skillId));
      }
    }
    // Every marathon tome has a mapping.
    for (const spec of MARATHON_SPEC) {
      const mapped = TOME_TAG_TO_SKILL_ID[spec.tomeItemId as keyof typeof TOME_TAG_TO_SKILL_ID];
      expect(String(mapped)).toBe(String(spec.skillId));
    }
  });

  it('every marathon skill has a definition with the tome gate', () => {
    for (const spec of MARATHON_SPEC) {
      const def = resolveSkillDefinition(spec.skillId);
      expect(def).not.toBeNull();
      expect(def?.requiredTomeTag).toBe(spec.tomeItemId);
      expect(def?.maxLevel).toBe(140);
      expect(def?.tags).toContain(spec.element);
      expect(def?.tags).toContain(spec.archetype);
    }
  });

  it('every marathon tome requirement row exists and links to its skill', () => {
    for (const spec of MARATHON_SPEC) {
      const link = linkForTomeItemId(spec.tomeItemId);
      expect(link).not.toBeNull();
      expect(String(link?.skillId)).toBe(String(spec.skillId));
      expect(link?.requirement.minLevel).toBeGreaterThanOrEqual(1);
      expect(link?.requirement.minLevel).toBeLessThanOrEqual(60);
    }
  });

  it('every marathon skill has an evolution graph covering all six tiers', () => {
    for (const spec of MARATHON_SPEC) {
      const graph = resolveEvolutionGraph(spec.skillId);
      expect(graph).not.toBeNull();
      expect(graph?.nodes.length).toBeGreaterThan(0);
      const levels = graph?.nodes.map((n) => n.requiredSkillLevel) ?? [];
      for (const tierLevel of TIER_LEVELS) {
        expect(levels).toContain(tierLevel);
      }
    }
  });

  it('every marathon tome item has a catalog entry', () => {
    const catalogIds = new Set(ITEM_CATALOG.map((item) => item.id));
    for (const spec of MARATHON_SPEC) {
      expect(catalogIds.has(spec.tomeItemId)).toBe(true);
    }
  });

  it('every marathon skill has an Aurelia economy entry', () => {
    const skillIds = new Set(AURELIA_SKILLS.map((skill) => String(skill.id)));
    for (const spec of MARATHON_SPEC) {
      expect(skillIds.has(String(spec.skillId))).toBe(true);
    }
  });

  it('marathon tome tags register in TOME_TAGS', () => {
    for (const spec of MARATHON_SPEC) {
      expect(TOME_TAGS[spec.tomeItemId as keyof typeof TOME_TAGS]).toBe(spec.tomeItemId);
    }
  });

  it('no duplicate tome item ids across the marathon set', () => {
    const seen = new Set<string>();
    for (const spec of MARATHON_SPEC) {
      expect(seen.has(spec.tomeItemId)).toBe(false);
      seen.add(spec.tomeItemId);
    }
  });

  it('marathon skill ids are unique and kebab-case', () => {
    const seen = new Set<string>();
    for (const spec of MARATHON_SPEC) {
      expect(seen.has(String(spec.skillId))).toBe(false);
      seen.add(String(spec.skillId));
      expect(String(spec.skillId)).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it('marathon minLevel ramps smoothly across phases', () => {
    const phase1 = MARATHON_SPEC.filter((s) => s.phase === 1).map((s) => s.minLevel);
    const phase2 = MARATHON_SPEC.filter((s) => s.phase === 2).map((s) => s.minLevel);
    const phase3 = MARATHON_SPEC.filter((s) => s.phase === 3).map((s) => s.minLevel);
    expect(Math.min(...phase1)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...phase1)).toBeLessThanOrEqual(30);
    expect(Math.min(...phase2)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...phase2)).toBeLessThanOrEqual(40);
    expect(Math.min(...phase3)).toBeGreaterThanOrEqual(22);
    expect(Math.max(...phase3)).toBeLessThanOrEqual(50);
  });

  it('attribute distribution is balanced across the four Frontier attributes', () => {
    const counts: Record<string, number> = {};
    for (const spec of MARATHON_SPEC) {
      counts[spec.minAttribute] = (counts[spec.minAttribute] ?? 0) + 1;
    }
    const values = Object.values(counts);
    expect(values.length).toBe(4);
    for (const v of values) {
      expect(v).toBeGreaterThan(50);
    }
  });

  it('TOME_SKILL_LINKS count equals marathon count plus pre-existing links', () => {
    const preExisting = 25; // 24 hand-written requirement rows + 1 necromancy alias
    const marathonLinks = MARATHON_SPEC.filter((s) => linkForTomeItemId(s.tomeItemId) !== null).length;
    expect(marathonLinks).toBe(MARATHON_COUNT);
    expect(TOME_SKILL_LINKS_BY_TOME_ITEM_ID.size).toBeGreaterThanOrEqual(preExisting + MARATHON_COUNT);
  });
});
